using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Diagnostics;

// Windows x64 only. Keep all D3D calls on the graphics thread of the source
// host. The renderer gets no process handles and never chooses the target PID.
static partial class ObsSourceHost
{
    [DllImport(Obs, CallingConvention=C)] static extern IntPtr gs_texture_get_obj(IntPtr texture);

    sealed class GameTextures : IDisposable
    {
        [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint rights, bool inherit, int id);
        [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32.dll")] static extern bool DuplicateHandle(IntPtr from, IntPtr handle, IntPtr to, out IntPtr dest, uint access, bool inherit, uint flags);
        [StructLayout(LayoutKind.Sequential)]
        struct Desc { public uint width,height,mips,array,format,samples,quality,usage,bind,cpu,misc; }
        delegate void GetDevice(IntPtr resource, out IntPtr device);
        delegate void GetContext(IntPtr device, out IntPtr ctx);
        delegate int CreateTexture(IntPtr device, ref Desc desc, IntPtr data, out IntPtr texture);
        delegate int Share(IntPtr resource, IntPtr attrs, uint access, IntPtr name, out IntPtr handle);
        delegate void Copy(IntPtr ctx, IntPtr target, IntPtr source);
        delegate void Flush(IntPtr ctx);
        delegate int Query(IntPtr dev, ref long desc, out IntPtr query);
        delegate void End(IntPtr ctx, IntPtr query);
        delegate int GetData(IntPtr ctx, IntPtr query, IntPtr data, uint size, uint flags);
        static T Method<T>(IntPtr obj, int index) where T:class {
            return (T)(object)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(obj),index*IntPtr.Size),typeof(T));
        }

        sealed class Slot {
            public IntPtr texture, remote, fence;
            public long serial;
            public int width, height;
            public bool pending;
        }
        // A decoder and the display compositor may each retain several
        // surfaces. Allocate lazily, bounded at 8 (about 63 MiB at 1080p).
        readonly Slot[] slots = {new Slot(),new Slot(),new Slot(),new Slot(),
            new Slot(),new Slot(),new Slot(),new Slot()};
        [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr CreateWaitableTimerEx(IntPtr attr,string name,uint flags,uint access);
        [DllImport("kernel32.dll")] static extern bool SetWaitableTimer(IntPtr timer,ref long time,int period,IntPtr callback,IntPtr arg,bool resume);
        [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr timer,uint ms);
        readonly IntPtr timer;
        double deadline;
        readonly IntPtr parent;
        IntPtr device, context;
        Copy copy;
        Flush flush;
        End end;
        GetData ready;
        long serial, lastSent;
        readonly Stopwatch clock = Stopwatch.StartNew();
        long lastRelease;
        public GameTextures(int owner) {
            parent = OpenProcess(0x40,false,owner); // PROCESS_DUP_HANDLE
            if (parent == IntPtr.Zero) throw new InvalidOperationException("Texture owner unavailable");
            timer=CreateWaitableTimerEx(IntPtr.Zero,null,2,0x100002);
        }
        public void Pace() {
            double now=clock.Elapsed.TotalMilliseconds;
            deadline+=1000.0/60;
            if (deadline<now) deadline=now+1;
            long delta=-(long)Math.Max(1,(deadline-now)*10000);
            if (timer!=IntPtr.Zero && SetWaitableTimer(timer,ref delta,0,IntPtr.Zero,IntPtr.Zero,false))
                WaitForSingleObject(timer,20);
            else System.Threading.Thread.Sleep(Math.Max(1,(int)(deadline-now)));
        }
        void ReleaseSlot(Slot slot) {
            if (slot.remote != IntPtr.Zero) {
                IntPtr local;
                if (DuplicateHandle(parent,slot.remote,GetCurrentProcess(),out local,0,false,3)) CloseHandle(local);
                slot.remote=IntPtr.Zero;
            }
            if (slot.texture!=IntPtr.Zero) Marshal.Release(slot.texture);
            if (slot.fence!=IntPtr.Zero) Marshal.Release(slot.fence);
            slot.texture=slot.fence=IntPtr.Zero;
        }
        void Prepare(Slot slot, int w, int h) {
            if (slot.texture!=IntPtr.Zero && slot.width==w && slot.height==h) return;
            ReleaseSlot(slot);
            var d=new Desc {width=(uint)w,height=(uint)h,mips=1,array=1,format=87,samples=1,
                bind=0x28,misc=0x802}; // BGRA8, render target + shader resource, SHARED | SHARED_NTHANDLE
            Marshal.ThrowExceptionForHR(Method<CreateTexture>(device,5)(device,ref d,IntPtr.Zero,out slot.texture));
            long desc=0; // D3D11_QUERY_EVENT
            Marshal.ThrowExceptionForHR(Method<Query>(device,24)(device,ref desc,out slot.fence));
            var id=new Guid("30961379-4609-4a41-998e-54fe567ee0c1");
            IntPtr resource;
            Marshal.ThrowExceptionForHR(Marshal.QueryInterface(slot.texture,ref id,out resource));
            try {
                IntPtr local;
                Marshal.ThrowExceptionForHR(Method<Share>(resource,13)(resource,IntPtr.Zero,0x80000001,IntPtr.Zero,out local));
                try {
                    if (!DuplicateHandle(GetCurrentProcess(),local,parent,out slot.remote,0,false,2))
                        throw new InvalidOperationException("Texture transfer unavailable");
                } finally {CloseHandle(local);}
            } finally {Marshal.Release(resource);}
            slot.width=w; slot.height=h;
        }
        public void Release(long token) {
            foreach(var slot in slots) if (!slot.pending && slot.serial==token && token>0) {
                slot.serial=0;
                lastRelease=clock.ElapsedMilliseconds;
            }
        }
        public void CaptureFrame(Stream pipe, IntPtr source, IntPtr render, int w, int h) {
            // Publish only completed GPU copies. A slot in use by Chromium
            // stays immutable until allReferencesReleased acknowledges it.
            Slot newest=null;
            int outstanding=0;
            foreach(var slot in slots) {
                if (!slot.pending) continue;
                int hr=ready(context,slot.fence,IntPtr.Zero,0,1);
                Marshal.ThrowExceptionForHR(hr);
                if (hr!=0) {outstanding++;continue;}
                slot.pending=false;
                if (slot.serial<=lastSent || slot.width!=w || slot.height!=h) {slot.serial=0;continue;}
                // Multiple fences may signal together after a GPU stall.
                // Never send an older copy or touch a slot owned by Chromium.
                if (newest!=null && newest.serial>slot.serial) {slot.serial=0;continue;}
                if (newest!=null) newest.serial=0;
                newest=slot;
            }
            if (newest!=null) {
                var slot=newest;
                lastSent=slot.serial;
                PublishObject(pipe,new {kind="texture", token=slot.serial, nt=slot.remote.ToInt64(), width=w,height=h});
            }
            Slot free=Array.Find(slots,s=>s.serial==0);
            // Bound queued GPU work separately from the downstream pool.
            if(free==null || outstanding>=3) {
                if(clock.ElapsedMilliseconds-lastRelease>1800) throw new TimeoutException("GPU frame release timeout");
                return;
            }
            if (!DrawSource(source,render,(uint)w,(uint)h)) return;
            var input=gs_texture_get_obj(gs_texrender_get_texture(render));
            if (input==IntPtr.Zero) throw new InvalidOperationException("No D3D11 texture");
            if (device==IntPtr.Zero) {
                Method<GetDevice>(input,3)(input,out device);
                Method<GetContext>(device,40)(device,out context);
                copy=Method<Copy>(context,47);
                flush=Method<Flush>(context,111);
                end=Method<End>(context,28);
                ready=Method<GetData>(context,29);
                lastRelease=clock.ElapsedMilliseconds;
            }
            Prepare(free,w,h);
            copy(context,free.texture,input);
            end(context,free.fence);
            flush(context);
            free.serial=++serial;
            free.pending=true;
        }
        public void Dispose() {
            if(timer!=IntPtr.Zero)CloseHandle(timer);
            foreach(var s in slots)ReleaseSlot(s);
            if(context!=IntPtr.Zero)Marshal.Release(context);
            if(device!=IntPtr.Zero)Marshal.Release(device);
            CloseHandle(parent);
        }
    }
}
