using System;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

static partial class ObsSourceHost
{
    const string Obs = "obs.dll";
    const CallingConvention C = CallingConvention.Cdecl;
    const int Bgra = 5;
    const uint Video = 1;

    [StructLayout(LayoutKind.Sequential)]
    struct VideoInfo
    {
        public IntPtr Graphics;
        public uint FpsNumerator, FpsDenominator, BaseWidth, BaseHeight, OutputWidth, OutputHeight;
        public int Format;
        public uint Adapter;
        public int GpuConversion, ColorSpace, Range, Scale;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct AudioInfo { public uint SampleRate; public int Speakers; }

    [StructLayout(LayoutKind.Sequential)]
    struct Color { public float Red, Green, Blue, Alpha; }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool SetDllDirectory(string path);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr LoadLibrary(string path);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_get_version_string();
    [DllImport(Obs, CallingConvention = C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool obs_startup(byte[] locale, byte[] config, IntPtr store);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_shutdown();
    [DllImport(Obs, CallingConvention = C)] static extern void obs_add_data_path(byte[] path);
    [DllImport(Obs, CallingConvention = C)] static extern int obs_reset_video(ref VideoInfo info);
    [DllImport(Obs, CallingConvention = C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool obs_reset_audio(ref AudioInfo info);
    [DllImport(Obs, CallingConvention = C)] static extern int obs_open_module(out IntPtr module, byte[] path, byte[] data);
    [DllImport(Obs, CallingConvention = C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool obs_init_module(IntPtr module);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_post_load_modules();
    [DllImport(Obs, CallingConvention = C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool obs_enum_input_types(UIntPtr index, out IntPtr id);
    [DllImport(Obs, CallingConvention = C)] static extern uint obs_get_source_output_flags(byte[] id);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_source_get_display_name(byte[] id);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_data_create_from_json(byte[] json);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_data_release(IntPtr data);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_source_create(byte[] id, byte[] name, IntPtr data, IntPtr hotkeys);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_source_release(IntPtr source);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_source_inc_showing(IntPtr source);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_source_inc_active(IntPtr source);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_source_dec_showing(IntPtr source);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_source_dec_active(IntPtr source);
    [DllImport(Obs, CallingConvention = C)] static extern uint obs_source_get_width(IntPtr source);
    [DllImport(Obs, CallingConvention = C)] static extern uint obs_source_get_height(IntPtr source);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_source_video_render(IntPtr source);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_enter_graphics();
    [DllImport(Obs, CallingConvention = C)] static extern void obs_leave_graphics();
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr gs_texrender_create(int format, int depth);
    [DllImport(Obs, CallingConvention = C)] static extern void gs_texrender_destroy(IntPtr render);
    [DllImport(Obs, CallingConvention = C)] static extern void gs_texrender_reset(IntPtr render);
    [DllImport(Obs, CallingConvention = C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool gs_texrender_begin(IntPtr render, uint width, uint height);
    [DllImport(Obs, CallingConvention = C)] static extern void gs_texrender_end(IntPtr render);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr gs_texrender_get_texture(IntPtr render);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr gs_stagesurface_create(uint width, uint height, int format);
    [DllImport(Obs, CallingConvention = C)] static extern void gs_stagesurface_destroy(IntPtr stage);
    [DllImport(Obs, CallingConvention = C)] static extern void gs_stage_texture(IntPtr stage, IntPtr texture);
    [DllImport(Obs, CallingConvention = C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool gs_stagesurface_map(IntPtr stage, out IntPtr data, out uint stride);
    [DllImport(Obs, CallingConvention = C)] static extern void gs_stagesurface_unmap(IntPtr stage);
    [DllImport(Obs, CallingConvention = C)] static extern void gs_clear(uint flags, ref Color color, float depth, byte stencil);
    [DllImport(Obs, CallingConvention = C)] static extern void gs_ortho(float left, float right, float top, float bottom, float near, float far);
    [DllImport(Obs, CallingConvention = C)] static extern void gs_matrix_identity();
    [UnmanagedFunctionPointer(C)] delegate void ObsLog(int level, IntPtr format, IntPtr values, IntPtr parameter);
    [DllImport(Obs, CallingConvention = C)] static extern void base_set_log_handler(ObsLog handler, IntPtr parameter);
    static readonly ObsLog QuietLog = delegate {};

    static byte[] Utf8(string text) { return Encoding.UTF8.GetBytes(text + "\0"); }

    static string ReadUtf8(IntPtr text)
    {
        if (text == IntPtr.Zero) return "";
        int length = 0;
        while (Marshal.ReadByte(text, length) != 0) length++;
        var buffer = new byte[length];
        Marshal.Copy(text, buffer, 0, length);
        return Encoding.UTF8.GetString(buffer);
    }

    static void Publish(Stream pipe, byte[] data, int length)
    {
        byte[] magic = { 75, 65, 68, 82 };
        var size = BitConverter.GetBytes(length);
        pipe.Write(magic, 0, magic.Length);
        pipe.Write(size, 0, size.Length);
        pipe.Write(data, 0, length);
        pipe.Flush();
    }

    [STAThread]
    static int Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        try
        {
            if (args.Length == 3 && args[0] == "unpack")
            {
                Unpack(args[1], args[2]);
                return 0;
            }
            if (args.Length < 10) throw new ArgumentException("Expected host arguments.");
            var bin = args[0];
            SetDllDirectory(bin);
            if (LoadLibrary(Path.Combine(bin, Obs)) == IntPtr.Zero)
                throw new InvalidOperationException("Could not load the bundled obs.dll (Windows error " + Marshal.GetLastWin32Error() +
                    "). Check the Microsoft Visual C++ x64 Redistributable included in ObsRuntime.");
            base_set_log_handler(QuietLog, IntPtr.Zero);
            if (args[5] == "qt-probe" || args[5] == "qt-run") return RunQt(args);
            if (!obs_startup(Utf8("ru-RU"), Utf8(args[4]), IntPtr.Zero)) throw new InvalidOperationException("libobs startup failed.");
            try
            {
                obs_add_data_path(Utf8(args[1].Replace('\\', '/') + "/"));
                var audio = new AudioInfo { SampleRate = 48000, Speakers = 2 };
                obs_reset_audio(ref audio);
                int width = int.Parse(args[8]), height = int.Parse(args[9]);
                var graphics = Marshal.AllocHGlobal(Utf8(Path.Combine(bin, "libobs-d3d11.dll")).Length);
                try
                {
                    byte[] path = Utf8(Path.Combine(bin, "libobs-d3d11.dll"));
                    Marshal.Copy(path, 0, graphics, path.Length);
                    // RGBA, Rec.709, full range, bilinear. Integer fields mirror the libobs ABI.
                    var video = new VideoInfo { Graphics = graphics, FpsNumerator = args[6] == "game_capture" ? 60u : 30u, FpsDenominator = 1,
                        BaseWidth = 1280, BaseHeight = 720, OutputWidth = 1280, OutputHeight = 720,
                        Format = 6, ColorSpace = 2, Range = 2, Scale = 3 };
                    int status = obs_reset_video(ref video);
                    if (status != 0) throw new InvalidOperationException("libobs D3D11 initialization failed (" + status + ").");
                }
                finally { Marshal.FreeHGlobal(graphics); }
                bool frontend = TryFrontend(args.Length > 10 ? args[10] : null);
                if (args[5] == "filter") { FilterHost(args,width,height); return 0; }
                IntPtr module;
                int result = obs_open_module(out module, Utf8(args[2]), Utf8(args[3]));
                if (result != 0) throw new InvalidOperationException("OBS module could not be opened (" + result + "). Check its version and dependencies.");
                if (!obs_init_module(module)) throw new InvalidOperationException("OBS module initialization failed.");
                obs_post_load_modules();
                using (var pipe = Console.OpenStandardOutput())
                {
                    if (args[5] == "probe")
                    {
                        ProbeCapabilities(pipe);
                    }
                    else if (args[5] == "inspect")
                    {
                        var settings = obs_get_source_defaults(Utf8(args[6]));
                        var properties = obs_get_source_properties(Utf8(args[6]));
                        try {
                            if (args[7].Length > 0) {
                                var changes = obs_data_create_from_json(Utf8(File.ReadAllText(args[7])));
                                if (changes == IntPtr.Zero) throw new InvalidOperationException("Некорректные параметры фильтра.");
                                if (settings == IntPtr.Zero) settings = changes;
                                else { obs_data_apply(settings,changes); obs_data_release(changes); }
                                if (properties != IntPtr.Zero) obs_properties_apply_settings(properties,settings);
                            }
                            PublishObject(pipe, new { properties = ReadProperties(properties), values = SettingsObject(settings, true) });
                        }
                        finally
                        {
                            if (settings != IntPtr.Zero) obs_data_release(settings);
                            if (properties != IntPtr.Zero) obs_properties_destroy(properties);
                        }
                    }
                    else Capture(pipe, args[7], width, height, frontend, args[6] == "game_capture", args.Length>11 ? int.Parse(args[11]) : 0);
                }
            }
            finally { obs_shutdown(); }
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
    }

    static void Unpack(string archive, string destination)
    {
        using (var zip = ZipFile.OpenRead(archive))
        {
            long total = 0;
            if (zip.Entries.Count > 10000) throw new InvalidOperationException("Too many files in the plugin package.");
            foreach (var entry in zip.Entries)
            {
                total = checked(total + entry.Length);
                if (total > 512L * 1024 * 1024) throw new InvalidOperationException("Plugin package exceeds 512 MB when extracted.");
                string name = entry.FullName.Replace('\\', '/');
                string[] parts = name.TrimEnd('/').Split('/');
                foreach (string part in parts)
                {
                    string stem = part.Split('.')[0].ToUpperInvariant();
                    bool reserved = stem == "CON" || stem == "PRN" || stem == "AUX" || stem == "NUL" ||
                        System.Text.RegularExpressions.Regex.IsMatch(stem, "^(COM|LPT)[1-9¹²³]$");
                    if (part.Length == 0 || part.EndsWith(".") || part.EndsWith(" ") || reserved || part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                        throw new InvalidOperationException("Invalid path in the plugin package.");
                }
                string path = Path.Combine(destination, Path.Combine(parts));
                if (name.EndsWith("/")) Directory.CreateDirectory(path);
                else
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    using (var input = entry.Open())
                    using (var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write)) input.CopyTo(output);
                }
            }
        }
    }

    static void Capture(Stream pipe, string settings, int width, int height, bool frontend, bool game, int owner)
    {
        var data = obs_data_create_from_json(Utf8(File.ReadAllText(settings)));
        if (data == IntPtr.Zero) throw new InvalidOperationException("Invalid OBS source settings.");
        IntPtr source;
        try { source = obs_load_source(data); }
        finally { obs_data_release(data); }
        if (source == IntPtr.Zero) throw new InvalidOperationException("OBS source creation failed.");
        obs_source_inc_showing(source);
        obs_source_inc_active(source);
        var stop = new ManualResetEvent(false);
        var commands = new ConcurrentQueue<string>();
        new Thread(() => {
            try
            {
                string line;
                while ((line = Console.ReadLine()) != null) commands.Enqueue(line);
            }
            catch (IOException) {}
            finally { stop.Set(); }
        }) { IsBackground = true }.Start();
        IntPtr render = IntPtr.Zero, stage = IntPtr.Zero;
        GameTextures textures=null;
        if (game && owner>0) try { textures=new GameTextures(owner); } catch (Exception) {}
        bool showing=false;
        try
        {
            obs_enter_graphics();
            try
            {
                render = gs_texrender_create(Bgra, 0);
                // Allocate a CPU staging surface only if we actually need readback.
                if (render == IntPtr.Zero) throw new InvalidOperationException("Could not allocate the OBS frame.");
            }
            finally { obs_leave_graphics(); }
            var jpeg = game ? Array.Find(ImageCodecInfo.GetImageEncoders(), c => c.FormatID == ImageFormat.Jpeg.Guid) : null;
            using (var quality = game ? new EncoderParameters(1) : null)
            using (var encoded = new MemoryStream())
            {
                if (game) quality.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 92L);
                var clock = Stopwatch.StartNew();
                string previous = ReadSourceSettings(source, false);
                long checkAfter = 0;
                Bitmap bitmap = null;
                byte[] row = null;
                try
                {
                    while (!stop.WaitOne(0))
                    {
                        long start = clock.ElapsedMilliseconds;
                        if (frontend)
                        {
                            PumpWindows();
                            if (kadr_take_properties_request()) PublishObject(pipe, new { kind = "showProperties" });
                        }
                        string command;
                        while (commands.TryDequeue(out command)) {
                            if (game && command.StartsWith("released:")) {
                                long token;
                                if (textures!=null && long.TryParse(command.Substring(9),out token)) textures.Release(token);
                            } else if (game && command=="fallback") {
                                if (textures!=null) textures.Dispose();
                                textures=null;
                            } else ExecuteCommand(pipe, source, command, frontend);
                        }
                        if (start >= checkAfter)
                        {
                            checkAfter = start + 350;
                            var current = ReadSourceSettings(source, false);
                            if (current != previous)
                            {
                                previous = current;
                                PublishObject(pipe, new { kind = "settings", settings = current });
                            }
                        }
                        if (game && (obs_source_get_width(source) == 0 || obs_source_get_height(source) == 0))
                        {
                            if (showing) PublishObject(pipe, new { kind = "waiting" });
                            showing=false;
                            stop.WaitOne(120);
                            continue;
                        }
                        double aspect = (double)Math.Max(1, obs_source_get_width(source)) / Math.Max(1, obs_source_get_height(source));
                        int frameWidth = Math.Max(2, (int)Math.Round(Math.Min(width, height * aspect)));
                        int frameHeight = Math.Max(2, (int)Math.Round(Math.Min(height, width / aspect)));
                        if (game)
                        {
                            frameWidth = Math.Min(frameWidth, Math.Max(2, (int)obs_source_get_width(source)));
                            frameHeight = Math.Min(frameHeight, Math.Max(2, (int)obs_source_get_height(source)));
                        }
                        showing=true;
                        if (textures!=null) {
                            obs_enter_graphics();
                            try { textures.CaptureFrame(pipe,source,render,frameWidth,frameHeight); }
                            catch (Exception ex) {
                                Console.Error.WriteLine("D3D11: "+ex.Message);
                                textures.Dispose(); textures=null;
                            }
                            finally {obs_leave_graphics();}
                            if (textures!=null) {
                                textures.Pace();
                                continue;
                            }
                        }
                        if (bitmap == null || bitmap.Width != frameWidth || bitmap.Height != frameHeight)
                        {
                            if (bitmap != null) bitmap.Dispose();
                            bitmap = new Bitmap(frameWidth, frameHeight, PixelFormat.Format32bppPArgb);
                            row = new byte[frameWidth * 4];
                            obs_enter_graphics();
                            try
                            {
                                if (stage != IntPtr.Zero) gs_stagesurface_destroy(stage);
                                stage = gs_stagesurface_create((uint)frameWidth, (uint)frameHeight, Bgra);
                                if (stage == IntPtr.Zero) throw new InvalidOperationException("Could not allocate the OBS frame.");
                            }
                            finally { obs_leave_graphics(); }
                        }
                        if (RenderFrame(source, render, stage, bitmap, row))
                        {
                            encoded.Position = 0;
                            encoded.SetLength(0);
                            if (game) bitmap.Save(encoded, jpeg, quality);
                            else bitmap.Save(encoded, ImageFormat.Png);
                            Publish(pipe, encoded.GetBuffer(), (int)encoded.Length);
                        }
                        stop.WaitOne((int)Math.Max(0, (game ? 16 : 67) - (clock.ElapsedMilliseconds - start)));
                    }
                }
                finally { if (bitmap != null) bitmap.Dispose(); }
            }
        }
        finally
        {
            obs_enter_graphics();
            try
            {
                if (stage != IntPtr.Zero) gs_stagesurface_destroy(stage);
                if (textures!=null) textures.Dispose();
                if (render != IntPtr.Zero) gs_texrender_destroy(render);
            }
            finally { obs_leave_graphics(); }
            obs_source_dec_active(source);
            obs_source_dec_showing(source);
            obs_source_release(source);
        }
    }

    static bool DrawSource(IntPtr source, IntPtr render, uint width, uint height)
    {
            gs_texrender_reset(render);
            if (!gs_texrender_begin(render, width, height)) return false;
            try
            {
                var clear = new Color();
                gs_clear(1, ref clear, 0, 0);
                gs_ortho(0, Math.Max(1, obs_source_get_width(source)), 0, Math.Max(1, obs_source_get_height(source)), -100, 100);
                gs_matrix_identity();
                obs_source_video_render(source);
            }
            finally { gs_texrender_end(render); }
            return true;
    }

    static bool RenderFrame(IntPtr source, IntPtr render, IntPtr stage, Bitmap bitmap, byte[] row)
    {
        obs_enter_graphics();
        try
        {
            if (!DrawSource(source,render,(uint)bitmap.Width,(uint)bitmap.Height)) return false;
            gs_stage_texture(stage, gs_texrender_get_texture(render));
            IntPtr pixels;
            uint stride;
            if (!gs_stagesurface_map(stage, out pixels, out stride)) return false;
            try
            {
                var locked = bitmap.LockBits(new Rectangle(0, 0, bitmap.Width, bitmap.Height), ImageLockMode.WriteOnly, bitmap.PixelFormat);
                try
                {
                    for (int y = 0; y < bitmap.Height; y++)
                    {
                        Marshal.Copy(IntPtr.Add(pixels, y * (int)stride), row, 0, row.Length);
                        Marshal.Copy(row, 0, IntPtr.Add(locked.Scan0, y * locked.Stride), row.Length);
                    }
                }
                finally { bitmap.UnlockBits(locked); }
            }
            finally { gs_stagesurface_unmap(stage); }
            return true;
        }
        finally { obs_leave_graphics(); }
    }
}
