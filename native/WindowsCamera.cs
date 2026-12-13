using System;
using System.Diagnostics;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Threading;

// Produces NV12 frames for the installed OBS DirectShow camera's public shared-memory interface.
internal static class WindowsCamera
{
    private const int Width = 854;
    private const int Height = 480;
    private const int Payload = Width * Height * 3 / 2;
    private const int FrameHeader = 32;
    private const int Header = 96;
    private const int Stride = (Payload + FrameHeader + 31) & ~31;

    private static int Main()
    {
        try
        {
            using (var map = MemoryMappedFile.CreateNew("OBSVirtualCamVideo", Header + Stride * 3))
            using (var view = map.CreateViewAccessor())
            using (var stream = Console.OpenStandardInput())
            {
                view.Write(8, 1);
                for (var frame = 0; frame < 3; frame++) view.Write(12 + 4 * frame, Header + Stride * frame);
                view.Write(28, Width);
                view.Write(32, Height);
                view.Write(40, 10000000L / 30);
                Console.WriteLine("READY");
                var bytes = new byte[Payload];
                var counter = 0;
                try
                {
                    while (ReadFrame(stream, bytes))
                    {
                        var number = ++counter;
                        var slot = Header + Stride * (number % 3);
                        view.Write(0, number);
                        view.Write(slot, (long)(Stopwatch.GetTimestamp() * (1e9 / Stopwatch.Frequency)));
                        view.WriteArray(slot + FrameHeader, bytes, 0, bytes.Length);
                        Thread.MemoryBarrier();
                        view.Write(4, number);
                        view.Write(8, 2);
                    }
                }
                finally { view.Write(8, 3); }
            }
            return 0;
        }
        catch (IOException) { Console.Error.WriteLine("Camera mapping is unavailable or in use."); return 2; }
    }

    private static bool ReadFrame(Stream input, byte[] frame)
    {
        var offset = 0;
        while (offset < frame.Length)
        {
            var count = input.Read(frame, offset, frame.Length - offset);
            if (count == 0) return false;
            offset += count;
        }
        return true;
    }
}
