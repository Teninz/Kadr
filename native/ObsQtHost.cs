using System;
using System.IO;
using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Threading;

static partial class ObsSourceHost
{
    const string QtAdapter = "obs-frontend-api.dll";
    [UnmanagedFunctionPointer(C)] delegate int PollQt();
    [UnmanagedFunctionPointer(C)] delegate void SendQt(int action);
    [DllImport(QtAdapter, ExactSpelling=true, CallingConvention=C, CharSet=CharSet.Unicode)]
    static extern void kadr_qt_init(string folder,string config,int probe,int ru,int state);
    [DllImport(QtAdapter, CallingConvention=C)] static extern IntPtr kadr_qt_discover();
    [DllImport(QtAdapter, CallingConvention=C)] static extern void kadr_qt_run(PollQt poll, SendQt send, int control,int embedded);
    [DllImport(QtAdapter, CallingConvention=C)] static extern int kadr_qt_place(IntPtr owner,int x,int y,int width,int height);
    [DllImport(QtAdapter, CallingConvention=C)] static extern void kadr_qt_exit();
    [DllImport(QtAdapter, CallingConvention=C)] static extern void kadr_qt_finish();

    static int RunQt(string[] args)
    {
        bool probe = args[5] == "qt-probe";
        string qt = Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"ObsQt");
        SetDllDirectory(qt);
        Environment.SetEnvironmentVariable("QT_PLUGIN_PATH",qt);
        Environment.SetEnvironmentVariable("QT_QPA_PLATFORM_PLUGIN_PATH",Path.Combine(qt,"platforms"));
        if (LoadLibrary(Path.Combine(qt,QtAdapter)) == IntPtr.Zero)
            throw new InvalidOperationException("Qt 6 adapter could not load (" + Marshal.GetLastWin32Error() + ").");
        if (!obs_startup(Utf8(args[6]),Utf8(args[4].Replace('\\','/')),IntPtr.Zero))
            throw new InvalidOperationException("libobs startup failed.");
        try {
            obs_add_data_path(Utf8(args[1].Replace('\\','/') + "/"));
            kadr_qt_init(qt,args[4],probe?1:0,args[6]=="ru-RU"?1:0,int.Parse(args[7]));
            try {
                IntPtr module;
                int error=obs_open_module(out module,Utf8(args[2].Replace('\\','/')),Utf8(args[3].Replace('\\','/')));
                if(error!=0) throw new InvalidOperationException("Qt plugin load error " + error + ". Check Qt version and frontend API dependencies.");
                if(!obs_init_module(module)) throw new InvalidOperationException("Qt plugin initialization failed.");
                obs_post_load_modules();
                string docks=ReadUtf8(kadr_qt_discover());
                if (docks=="[]") throw new InvalidOperationException("The plugin did not register a Qt dock.");
                Console.WriteLine("KADR_DOCK " + docks);
                if(probe) return 0;
                var queue=new ConcurrentQueue<int>();
                IntPtr parent=new IntPtr(long.Parse(args[9]));
                int[] position=null;
                var reader=new Thread(new ThreadStart(delegate {
                    try {
                        string line;
                        while ((line=Console.ReadLine())!=null) {
                            if(line=="close") break;
                            if(line.StartsWith("rect ")) {
                                var parts=line.Split(' ');
                                if(parts.Length==5) {
                                    int x,y,w,h;
                                    if(int.TryParse(parts[1],out x) && int.TryParse(parts[2],out y) &&
                                       int.TryParse(parts[3],out w) && int.TryParse(parts[4],out h))
                                        Interlocked.Exchange(ref position,new int[]{x,y,w,h});
                                }
                            }
                            if(line=="show") queue.Enqueue(3);
                            else if(line=="0" || line=="1" || line=="2") queue.Enqueue(int.Parse(line));
                        }
                    } catch(IOException) {}
                    finally { queue.Enqueue(-1); }
                }));
                reader.IsBackground=true;
                reader.Start();
                kadr_qt_run(delegate {
                    var rect=Interlocked.Exchange(ref position,null);
                    if(rect!=null && kadr_qt_place(parent,rect[0],rect[1],rect[2],rect[3])==0)
                        Console.WriteLine("KADR_DETACHED");
                    int cmd; return queue.TryDequeue(out cmd)?cmd:-2;
                },
                    delegate(int action) {
                        try { Console.WriteLine(action==1?"KADR_START":"KADR_STOP"); }
                        catch(IOException) { queue.Enqueue(-1); }
                    },args[8]=="control"?1:0,args.Length>10 && args[10]=="embed"?1:0);
            } finally { kadr_qt_exit(); }
        } finally {
            obs_shutdown();
            kadr_qt_finish();
        }
        return 0;
    }
}
