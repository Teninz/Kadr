using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Diagnostics;
using System.Security.Cryptography;

[ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioActivation
{
    void GetActivateResult(out int result, [MarshalAs(UnmanagedType.IUnknown)] out object client);
}

[ComVisible(true), Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioCompletion
{
    [PreserveSig] int ActivateCompleted(IAudioActivation operation);
}

[ComVisible(true), Guid("94ea2b94-e9cc-49e0-c0ff-ee64ca8f5b90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAgileObject {}

[ComVisible(true), ClassInterface(ClassInterfaceType.None)]
public sealed class AudioCompletion : IAudioCompletion, IAgileObject
{
    internal readonly ManualResetEvent Ready = new ManualResetEvent(false);
    internal int Result;
    internal object Client;
    public int ActivateCompleted(IAudioActivation operation)
    {
        try { operation.GetActivateResult(out Result, out Client); }
        catch (Exception error) { Result = error.HResult; }
        finally { Ready.Set(); }
        return 0;
    }
}

internal static class WindowsAudio
{
    private const uint Loopback = 0x00020000;
    private const uint AutoConvertPcm = 0x80000000;
    private const uint DefaultSrcQuality = 0x08000000;
    private const uint Silent = 0x2;
    private const int BlockAlign = 4;
    private static volatile bool hostClosed;

    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length < 1 || args.Length > 2) return 2;
        try
        {
            if (args[0] == "list") { ListDevices(); return 0; }
            if (args[0] == "apps") { Application(null); return 0; }
            if (args[0] != "desktop" && args[0] != "microphone" && args[0] != "application") return 2;
            var host = new Thread(WatchHost) { IsBackground = true };
            host.Start();
            if (args[0] == "application")
            {
                if (args.Length != 2) return 2;
                Exception failure = null;
                var worker = new Thread(delegate() {
                    try {
                        using (var app = Application(args[1]))
                        {
                            if (app == null) throw new InvalidOperationException("APP_UNAVAILABLE");
                            Capture(true, null, app);
                        }
                    } catch (Exception e) { failure = e; }
                });
                worker.SetApartmentState(ApartmentState.MTA);
                worker.Start();
                worker.Join();
                if (failure != null) throw failure;
                return 0;
            }
            Capture(args[0] == "desktop", args.Length == 2 ? Encoding.UTF8.GetString(Convert.FromBase64String(args[1])) : null);
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("WASAPI 0x{0:X8}: {1}", error.HResult, error.Message);
            return 1;
        }
    }

    private static void WatchHost()
    {
        try { Console.OpenStandardInput().ReadByte(); }
        catch (IOException) { }
        finally { hostClosed = true; }
    }

    private static string Encode(string value)
    {
        return Convert.ToBase64String(Encoding.UTF8.GetBytes(value));
    }

    // Enumerate active endpoints without activating any capture or playback clients.
    private static void ListDevices()
    {
        var enumerator = (IDeviceEnumerator)new DeviceEnumerator();
        try
        {
            for (int flow = 0; flow < 2; flow++)
            {
                IDeviceCollection devices = null;
                string preferred = null;
                try { preferred = DefaultDeviceId(enumerator, flow); } catch (COMException) { }
                try
                {
                    enumerator.EnumAudioEndpoints(flow, 1, out devices);
                    uint count;
                    devices.GetCount(out count);
                    for (uint i = 0; i < count; i++)
                    {
                        IDevice device = null;
                        try
                        {
                            devices.Item(i, out device);
                            string id = DeviceId(device);
                            Console.WriteLine("{0}\t{1}\t{2}\t{3}", flow, id == preferred ? 1 : 0, Encode(id), Encode(DeviceName(device)));
                        }
                        catch (COMException) { }
                        finally { Release(device); }
                    }
                }
                finally { Release(devices); }
            }
        }
        finally { Release(enumerator); }
    }

    // Never persist paths or window titles. After restart only rebind an unambiguous executable.
    private static Process Application(string token)
    {
        int session = Process.GetCurrentProcess().SessionId;
        Process exact = null, candidate = null;
        int matches = 0;
        using (var sha = SHA256.Create())
        foreach (Process app in Process.GetProcesses())
        {
            try
            {
                if (app.SessionId != session || app.MainWindowHandle == IntPtr.Zero) continue;
                string name = app.ProcessName;
                if (String.Equals(name, "Kadr", StringComparison.OrdinalIgnoreCase) ||
                    String.Equals(name, "electron", StringComparison.OrdinalIgnoreCase)) continue;
                string path = app.MainModule.FileName.ToUpperInvariant();
                string key = BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(path))).Replace("-", "");
                string id = key + "." + app.Id + "." + app.StartTime.ToUniversalTime().Ticks;
                if (token == null) Console.WriteLine("{0}\t{1}", id, Encode(name));
                else if (token == id) exact = app;
                else if (token.StartsWith(key + ".", StringComparison.Ordinal)) { candidate = app; matches++; }
            }
            catch (Exception) { /* Process exited or denied access. */ }
            finally { if (app != candidate && app != exact) app.Dispose(); }
        }
        return exact ?? (matches == 1 ? candidate : null);
    }

    [StructLayout(LayoutKind.Explicit, Size = 24)]
    private struct ActivationVariant
    {
        [FieldOffset(0)] public ushort Type;
        [FieldOffset(8)] public int Length;
        [FieldOffset(16)] public IntPtr Data;
    }

    [DllImport("Mmdevapi.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int ActivateAudioInterfaceAsync(string path, ref Guid iid,
        ref ActivationVariant parameters, IAudioCompletion handler, out IAudioActivation operation);

    private static IAudioClient ActivateProcess(Process app)
    {
        var handler = new AudioCompletion();
        Guid iid = typeof(IAudioClient).GUID;
        var blob = new ActivationVariant { Type = 65, Length = 12, Data = Marshal.AllocHGlobal(12) };
        IAudioActivation operation = null;
        try {
            // AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK, PID, INCLUDE_TARGET_PROCESS_TREE
            Marshal.Copy(new int[] { 1, app.Id, 0 }, 0, blob.Data, 3);
            if (app.HasExited) throw new InvalidOperationException("APP_UNAVAILABLE");
            Marshal.ThrowExceptionForHR(ActivateAudioInterfaceAsync(@"VAD\Process_Loopback", ref iid, ref blob, handler, out operation));
            if (!handler.Ready.WaitOne(8000)) throw new TimeoutException();
            Marshal.ThrowExceptionForHR(handler.Result);
            if (app.HasExited) throw new InvalidOperationException("APP_UNAVAILABLE");
            return (IAudioClient)handler.Client;
        } finally {
            Release(operation);
            Marshal.FreeHGlobal(blob.Data);
            GC.KeepAlive(handler);
        }
    }

    private static void Capture(bool desktop, string pinned, Process app = null)
    {
        int flow = desktop ? 0 : 1;
        var enumerator = app == null ? (IDeviceEnumerator)new DeviceEnumerator() : null;
        IDevice device = null;
        IAudioClient client = null;
        ICaptureClient capture = null;
        bool started = false;
        try
        {
            if (app != null) client = ActivateProcess(app);
            else if (pinned == null) enumerator.GetDefaultAudioEndpoint(flow, 0, out device);
            else
            {
                enumerator.GetDevice(pinned, out device);
                int actualFlow;
                ((IEndpoint)device).GetDataFlow(out actualFlow);
                if (actualFlow != flow) throw new InvalidOperationException("Wrong device type");
            }
            string initialId = app == null ? DeviceId(device) : null;
            Guid clientId = typeof(IAudioClient).GUID;
            object service;
            if (app == null) {
                device.Activate(ref clientId, 23, IntPtr.Zero, out service);
                client = (IAudioClient)service;
            }
            var format = new WaveFormat {
                Tag = 1, Channels = 2, SampleRate = 48000, BytesPerSecond = 192000,
                BlockAlign = BlockAlign, BitsPerSample = 16
            };
            uint flags = AutoConvertPcm | (app == null ? DefaultSrcQuality : 0) | (desktop ? Loopback : 0);
            client.Initialize(0, flags, 1000000, 0, ref format, IntPtr.Zero);
            Guid captureId = typeof(ICaptureClient).GUID;
            client.GetService(ref captureId, out service);
            capture = (ICaptureClient)service;
            client.Start();
            started = true;

            using (var output = new BinaryWriter(Console.OpenStandardOutput()))
            {
                byte[] title = Encoding.UTF8.GetBytes(app == null ? DeviceName(device) : app.ProcessName);
                output.Write(title.Length);
                output.Write(title);
                output.Flush();
                byte[] buffer = new byte[48000 * BlockAlign / 10];
                DateTime nextCheck = DateTime.UtcNow.AddSeconds(1);
                while (!hostClosed)
                {
                    uint available;
                    capture.GetNextPacketSize(out available);
                    while (available > 0)
                    {
                        uint frames, status;
                        ulong devicePosition, counterPosition;
                        IntPtr data;
                        capture.GetBuffer(out data, out frames, out status, out devicePosition, out counterPosition);
                        int length = checked((int)frames * BlockAlign);
                        try
                        {
                            if (length > buffer.Length) buffer = new byte[length];
                            if ((status & Silent) != 0 || data == IntPtr.Zero) Array.Clear(buffer, 0, length);
                            else Marshal.Copy(data, buffer, 0, length);
                        }
                        finally { capture.ReleaseBuffer(frames); }
                        output.Write(buffer, 0, length);
                        capture.GetNextPacketSize(out available);
                    }
                    if (pinned == null && DateTime.UtcNow >= nextCheck)
                    {
                        if (app != null ? app.HasExited : initialId != DefaultDeviceId(enumerator, flow)) return;
                        nextCheck = DateTime.UtcNow.AddSeconds(1);
                    }
                    Thread.Sleep(8);
                }
            }
        }
        finally
        {
            try { if (started) client.Stop(); }
            finally
            {
                Release(capture);
                Release(client);
                Release(device);
                Release(enumerator);
            }
        }
    }

    private static string DefaultDeviceId(IDeviceEnumerator enumerator, int flow)
    {
        IDevice device = null;
        try
        {
            enumerator.GetDefaultAudioEndpoint(flow, 0, out device);
            return DeviceId(device);
        }
        finally { Release(device); }
    }

    private static string DeviceId(IDevice device)
    {
        string id;
        device.GetId(out id);
        return id;
    }

    private static string DeviceName(IDevice device)
    {
        IPropertyStore store = null;
        var key = new PropertyKey { Format = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"), Id = 14 };
        var value = new PropertyValue();
        try
        {
            device.OpenPropertyStore(0, out store);
            store.GetValue(ref key, out value);
            return value.Type == 31 ? Marshal.PtrToStringUni(value.Pointer) ?? "" : "";
        }
        catch (COMException) { return ""; }
        finally
        {
            PropVariantClear(ref value);
            Release(store);
        }
    }

    private static void Release(object value)
    {
        if (value != null) Marshal.ReleaseComObject(value);
    }

    [DllImport("ole32.dll")]
    private static extern int PropVariantClear(ref PropertyValue value);

    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    private struct WaveFormat
    {
        public ushort Tag, Channels;
        public uint SampleRate, BytesPerSecond;
        public ushort BlockAlign, BitsPerSample, ExtraSize;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PropertyKey
    {
        public Guid Format;
        public uint Id;
    }

    [StructLayout(LayoutKind.Explicit, Size = 24)]
    private struct PropertyValue
    {
        [FieldOffset(0)] public ushort Type;
        [FieldOffset(8)] public IntPtr Pointer;
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class DeviceEnumerator { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IDeviceEnumerator
    {
        void EnumAudioEndpoints(int flow, uint mask, out IDeviceCollection devices);
        void GetDefaultAudioEndpoint(int flow, int role, out IDevice device);
        void GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IDevice device);
    }

    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IDeviceCollection
    {
        void GetCount(out uint count);
        void Item(uint index, out IDevice device);
    }

    [ComImport, Guid("1BE09788-6894-4089-8586-9A2A6C265AC5"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IEndpoint
    {
        void GetDataFlow(out int flow);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IDevice
    {
        void Activate(ref Guid type, uint context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object result);
        void OpenPropertyStore(uint access, out IPropertyStore store);
        void GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    }

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore
    {
        void GetCount(out uint count);
        void GetAt(uint index, out PropertyKey key);
        void GetValue(ref PropertyKey key, out PropertyValue value);
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioClient
    {
        void Initialize(int mode, uint flags, long duration, long periodicity, ref WaveFormat format, IntPtr session);
        void GetBufferSize(out uint frames);
        void GetStreamLatency(out long latency);
        void GetCurrentPadding(out uint frames);
        void IsFormatSupported(int mode, IntPtr format, out IntPtr closest);
        void GetMixFormat(out IntPtr format);
        void GetDevicePeriod(out long standard, out long minimum);
        void Start();
        void Stop();
        void Reset();
        void SetEventHandle(IntPtr handle);
        void GetService(ref Guid id, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ICaptureClient
    {
        void GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devicePosition, out ulong counterPosition);
        void ReleaseBuffer(uint frames);
        void GetNextPacketSize(out uint frames);
    }
}
