using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

// A private libobs graph per active Kadr filter stack. Only the renderer-facing
// process resolves package paths. No commands or executable paths come from a scene.
static partial class ObsSourceHost
{
    [DllImport(Obs, CallingConvention=C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool obs_enum_filter_types(UIntPtr i, out IntPtr id);
    [DllImport(Obs, CallingConvention=C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool obs_enum_transition_types(UIntPtr i, out IntPtr id);
    [DllImport(Obs, CallingConvention=C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool obs_enum_encoder_types(UIntPtr i, out IntPtr id);
    [DllImport(Obs, CallingConvention=C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool obs_enum_output_types(UIntPtr i, out IntPtr id);
    [DllImport(Obs, CallingConvention=C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool obs_enum_service_types(UIntPtr i, out IntPtr id);
    delegate bool EnumType(UIntPtr i, out IntPtr id);
    static List<object> Descriptors(EnumType enumerate, bool source)
    {
        var items = new List<object>();
        IntPtr ptr;
        for(uint i=0; i<512 && enumerate(new UIntPtr(i),out ptr); ++i) {
            var id = ReadUtf8(ptr);
            var flags = source ? obs_get_source_output_flags(Utf8(id)) : 0;
            if (id == "scene" || id == "group" || id == "audio_line") continue;
            items.Add(new { id=id, label=source ? ReadUtf8(obs_source_get_display_name(Utf8(id))) : id, flags=flags });
        }
        return items;
    }
    static void ProbeCapabilities(Stream pipe)
    {
        PublishObject(pipe,new {
            schema=2, version=ReadUtf8(obs_get_version_string()), sources=Descriptors(obs_enum_input_types,true),
            filters=Descriptors(obs_enum_filter_types,true), transitions=Descriptors(obs_enum_transition_types,true),
            encoders=Descriptors(obs_enum_encoder_types,false), outputs=Descriptors(obs_enum_output_types,false),
            services=Descriptors(obs_enum_service_types,false)
        });
    }

    [DllImport(Obs, CallingConvention=C)] static extern void obs_data_apply(IntPtr target,IntPtr source);
    [DllImport(Obs, CallingConvention=C)] static extern void obs_register_source_s(ref SourceInfo info, UIntPtr size);
    [DllImport(Obs, CallingConvention=C)] static extern void obs_source_filter_add(IntPtr source,IntPtr filter);
    [DllImport(Obs, CallingConvention=C)] static extern IntPtr obs_source_get_filter_by_name(IntPtr source,byte[] name);
    [DllImport(Obs, CallingConvention=C)] static extern void obs_source_draw(IntPtr texture,int x,int y,uint width,uint height,[MarshalAs(UnmanagedType.I1)]bool flip);
    [DllImport(Obs, CallingConvention=C)] static extern IntPtr gs_texture_create(uint width,uint height,int format,uint levels,IntPtr data,uint flags);
    [DllImport(Obs, CallingConvention=C)] static extern void gs_texture_destroy(IntPtr texture);
    [DllImport(Obs, CallingConvention=C)] static extern void gs_texture_set_image(IntPtr texture,byte[] data,uint stride,[MarshalAs(UnmanagedType.I1)]bool flip);
    [UnmanagedFunctionPointer(C)] delegate IntPtr NameFn(IntPtr unused);
    [UnmanagedFunctionPointer(C)] delegate IntPtr CreateFn(IntPtr settings,IntPtr source);
    [UnmanagedFunctionPointer(C)] delegate void DestroyFn(IntPtr data);
    [UnmanagedFunctionPointer(C)] delegate uint SizeFn(IntPtr data);
    [UnmanagedFunctionPointer(C)] delegate void DrawFn(IntPtr data,IntPtr effect);

    // Prefix of obs_source_info through video_render. obs_register_source_s takes its size.
    [StructLayout(LayoutKind.Sequential)] struct SourceInfo {
        public IntPtr id;
        public uint type,flags;
        public IntPtr name,create,destroy,width,height,defaults,properties,update,activate,deactivate,show,hide,tick,render;
    }
    static uint fw,fh;
    static IntPtr texture;
    static readonly IntPtr inputName = Marshal.StringToHGlobalAnsi("kadr_frame");
    static readonly NameFn inputLabel = delegate { return inputName; };
    static readonly CreateFn createInput = delegate(IntPtr settings,IntPtr source) { return source; };
    static readonly DestroyFn destroyInput = delegate {};
    static readonly SizeFn inputWidth = delegate {return fw;};
    static readonly SizeFn inputHeight = delegate {return fh;};
    static readonly DrawFn drawInput = delegate { if (texture != IntPtr.Zero) obs_source_draw(texture,0,0,fw,fh,false); };
    static void RegisterInput(bool audio)
    {
        var info = new SourceInfo {id=inputName,flags=audio ? 2u : 1u,
            name=Marshal.GetFunctionPointerForDelegate(inputLabel),create=Marshal.GetFunctionPointerForDelegate(createInput),
            destroy=Marshal.GetFunctionPointerForDelegate(destroyInput),width=Marshal.GetFunctionPointerForDelegate(inputWidth),
            height=Marshal.GetFunctionPointerForDelegate(inputHeight),render=audio ? IntPtr.Zero : Marshal.GetFunctionPointerForDelegate(drawInput)};
        obs_register_source_s(ref info,new UIntPtr((uint)Marshal.SizeOf(info)));
    }

    sealed class FilterSpec { public string dll {get;set;} public string data {get;set;} public string id {get;set;} public string settings {get;set;} }
    static void FilterHost(string[] args,int width,int height)
    {
        bool audio = args[6] == "audio";
        fw = checked((uint)width); fh = checked((uint)height);
        var chain = Json.Deserialize<FilterSpec[]>(File.ReadAllText(args[7]));
        RegisterInput(audio);
        var modules = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var spec in chain) if (modules.Add(spec.dll)) {
            IntPtr module;
            if (obs_open_module(out module,Utf8(spec.dll),Utf8(spec.data))!=0 || !obs_init_module(module))
                throw new InvalidOperationException("Не загружается модуль фильтра " + spec.id);
        }
        obs_post_load_modules();
        var parent = obs_source_create(Utf8("kadr_frame"),Utf8("Kadr"),IntPtr.Zero,IntPtr.Zero);
        if(parent==IntPtr.Zero) throw new InvalidOperationException("Не удалось создать вход фильтра.");
        try {
            int index=0;
            foreach (var spec in chain) {
                var data=obs_data_create_from_json(Utf8(spec.settings));
                var name=Utf8("Filter " + (++index));
                var filter=obs_source_create(Utf8(spec.id),name,data,IntPtr.Zero);
                if(data!=IntPtr.Zero)obs_data_release(data);
                if(filter==IntPtr.Zero)throw new InvalidOperationException("Не удалось создать " + spec.id);
                obs_source_filter_add(parent,filter);
                obs_source_release(filter);
                var check=obs_source_get_filter_by_name(parent,name);
                if(check==IntPtr.Zero)throw new InvalidOperationException("Несовместимый фильтр " + spec.id);
                obs_source_release(check);
            }
            obs_source_inc_showing(parent);
            obs_source_inc_active(parent);
            try {
                using(var input=Console.OpenStandardInput())
                using(var output=Console.OpenStandardOutput()) {
                    if(audio) ProcessAudio(parent,input,output);
                    else ProcessVideo(parent,input,output);
                }
            } finally {obs_source_dec_active(parent);obs_source_dec_showing(parent);}
        } finally {obs_source_release(parent);}
    }

    static bool ReadBlock(Stream input,byte[] frame) {
        for(int p=0;p<frame.Length;) {
            int n=input.Read(frame,p,frame.Length-p);
            if(n<=0)return false;
            p+=n;
        }
        return true;
    }
    static void ProcessVideo(IntPtr parent,Stream input,Stream output)
    {
        const int Rgba = 3;
        var frame=new byte[checked(fw*fh*4)];
        obs_enter_graphics();
        texture=gs_texture_create(fw,fh,Rgba,1,IntPtr.Zero,2);
        var render=gs_texrender_create(Rgba,0);
        var stage=gs_stagesurface_create(fw,fh,Rgba);
        obs_leave_graphics();
        try {
            if(texture==IntPtr.Zero||stage==IntPtr.Zero||render==IntPtr.Zero)throw new InvalidOperationException("Ошибка создания текстуры D3D11.");
            PublishObject(output,new {ready=true});
            while(ReadBlock(input,frame)) {
                obs_enter_graphics();
                try {
                    gs_texture_set_image(texture,frame,fw*4,false);
                    gs_texrender_reset(render);
                    if(!gs_texrender_begin(render,fw,fh))throw new InvalidOperationException("Не удалось обработать кадр.");
                    try {
                        var clear=new Color();gs_clear(1,ref clear,0,0);
                        gs_ortho(0,Math.Max(1,obs_source_get_width(parent)),0,Math.Max(1,obs_source_get_height(parent)),-100,100);
                        gs_matrix_identity();
                        obs_source_video_render(parent);
                    } finally {gs_texrender_end(render);}
                    gs_stage_texture(stage,gs_texrender_get_texture(render));
                    IntPtr data;uint stride;
                    if(!gs_stagesurface_map(stage,out data,out stride))throw new InvalidOperationException("Ошибка чтения кадра.");
                    try {
                        int bytes=(int)fw*4;
                        if(stride==bytes)Marshal.Copy(data,frame,0,frame.Length);
                        else for(int y=0;y<fh;y++)Marshal.Copy(IntPtr.Add(data,(int)stride*y),frame,y*bytes,bytes);
                    } finally {gs_stagesurface_unmap(stage);}
                } finally {obs_leave_graphics();}
                Publish(output,frame,frame.Length);
            }
        } finally {
            obs_enter_graphics();
            if(stage!=IntPtr.Zero)gs_stagesurface_destroy(stage);
            if(render!=IntPtr.Zero)gs_texrender_destroy(render);
            if(texture!=IntPtr.Zero)gs_texture_destroy(texture);
            texture=IntPtr.Zero;
            obs_leave_graphics();
        }
    }

    [StructLayout(LayoutKind.Sequential)] struct AudioBlock {
        public IntPtr left,right,p2,p3,p4,p5,p6,p7;
        public uint frames;
        public ulong timestamp;
    }
    [StructLayout(LayoutKind.Sequential)] struct InputAudio {
        public IntPtr left,right,p2,p3,p4,p5,p6,p7;
        public uint frames,speakers,format,rate;
        public ulong timestamp;
    }
    [UnmanagedFunctionPointer(C)] delegate void AudioFn(IntPtr param,IntPtr src,ref AudioBlock block,[MarshalAs(UnmanagedType.I1)]bool muted);
    [DllImport(Obs,CallingConvention=C)] static extern void obs_source_add_audio_capture_callback(IntPtr source,AudioFn callback,IntPtr param);
    [DllImport(Obs,CallingConvention=C)] static extern void obs_source_remove_audio_capture_callback(IntPtr source,AudioFn callback,IntPtr param);
    [DllImport(Obs,CallingConvention=C)] static extern void obs_source_output_audio(IntPtr source,ref InputAudio audio);
    [DllImport(Obs,CallingConvention=C)] static extern ulong os_gettime_ns();
    static void ProcessAudio(IntPtr parent,Stream input,Stream output)
    {
        const int frames=1024,bytes=frames*4;
        var raw=new byte[bytes*2];
        var processed=new byte[bytes*2];
        var pin=GCHandle.Alloc(raw,GCHandleType.Pinned);
        AudioFn receive=delegate(IntPtr _,IntPtr src,ref AudioBlock block,bool muted) {
            if(block.left==IntPtr.Zero||block.right==IntPtr.Zero||muted)return;
            int length=(int)Math.Min(block.frames,frames)*4;
            Marshal.Copy(block.left,processed,0,length);
            Marshal.Copy(block.right,processed,bytes,length);
        };
        obs_source_add_audio_capture_callback(parent,receive,IntPtr.Zero);
        try {
            var audio=new InputAudio{left=pin.AddrOfPinnedObject(),right=IntPtr.Add(pin.AddrOfPinnedObject(),bytes),
                frames=frames,speakers=2,format=8,rate=48000,timestamp=os_gettime_ns()};
            PublishObject(output,new {ready=true});
            while(ReadBlock(input,raw)) {
                Array.Clear(processed,0,processed.Length);
                obs_source_output_audio(parent,ref audio);
                audio.timestamp+=1000000000UL*frames/48000;
                Publish(output,processed,processed.Length);
            }
        } finally {obs_source_remove_audio_capture_callback(parent,receive,IntPtr.Zero);pin.Free();}
    }
}
