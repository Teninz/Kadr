using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;

static partial class ObsSourceHost
{
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_load_source(IntPtr data);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_get_source_defaults(byte[] id);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_get_source_properties(byte[] id);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_source_properties(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_source_get_settings(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_properties_first(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_property_name(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_property_description(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_property_long_description(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_property_group_content(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_property_int_suffix(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_property_float_suffix(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_property_path_filter(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_property_list_item_name(IntPtr p, UIntPtr index);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_property_list_item_string(IntPtr p, UIntPtr index);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_data_get_json(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_data_get_json_with_defaults(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_source_get_weak_source(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_hotkey_get_registerer(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_hotkey_get_name(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_hotkey_get_description(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern int obs_property_get_type(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern int obs_property_int_min(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern int obs_property_int_max(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern int obs_property_int_step(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern int obs_property_int_type(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern int obs_property_float_type(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern int obs_property_text_type(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern int obs_property_group_type(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern int obs_property_list_format(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern int obs_property_list_type(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern int obs_property_path_type(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern int obs_property_button_type(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern int obs_hotkey_get_registerer_type(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern double obs_property_float_min(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern double obs_property_float_max(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern double obs_property_float_step(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool obs_property_visible(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool obs_property_enabled(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool obs_property_text_monospace(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_properties_destroy(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_weak_source_release(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool obs_property_next(ref IntPtr property);
    [DllImport(Obs, CallingConvention = C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool obs_property_button_clicked(IntPtr property, IntPtr source);
    [DllImport(Obs, CallingConvention = C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool obs_property_modified(IntPtr property, IntPtr values);
    [DllImport(Obs, CallingConvention = C)] static extern IntPtr obs_properties_get(IntPtr properties, byte[] name);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_source_update(IntPtr source, IntPtr data);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_source_reset_settings(IntPtr source, IntPtr data);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_properties_apply_settings(IntPtr p, IntPtr data);
    [DllImport(Obs, CallingConvention = C)] static extern UIntPtr obs_property_list_item_count(IntPtr p);
    [DllImport(Obs, CallingConvention = C)] static extern long obs_property_list_item_int(IntPtr p, UIntPtr index);
    [DllImport(Obs, CallingConvention = C)] static extern double obs_property_list_item_float(IntPtr p, UIntPtr index);
    [DllImport(Obs, CallingConvention = C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool obs_property_list_item_bool(IntPtr p, UIntPtr index);
    [DllImport(Obs, CallingConvention = C)] [return: MarshalAs(UnmanagedType.I1)] static extern bool obs_property_list_item_disabled(IntPtr p, UIntPtr index);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_source_send_mouse_click(IntPtr source, ref MouseEvent data, int button, [MarshalAs(UnmanagedType.I1)] bool up, uint count);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_source_send_mouse_move(IntPtr source, ref MouseEvent data, [MarshalAs(UnmanagedType.I1)] bool leave);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_source_send_mouse_wheel(IntPtr source, ref MouseEvent data, int x, int y);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_source_send_focus(IntPtr source, [MarshalAs(UnmanagedType.I1)] bool focus);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_source_send_key_click(IntPtr source, ref KeyEvent data, [MarshalAs(UnmanagedType.I1)] bool up);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_enum_hotkeys(HotkeyCallback call, IntPtr data);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_hotkey_enable_callback_rerouting([MarshalAs(UnmanagedType.I1)] bool enabled);
    [DllImport(Obs, CallingConvention = C)] static extern void obs_hotkey_trigger_routed_callback(UIntPtr id, [MarshalAs(UnmanagedType.I1)] bool pressed);

    [UnmanagedFunctionPointer(C)] [return: MarshalAs(UnmanagedType.I1)]
    delegate bool HotkeyCallback(IntPtr data, UIntPtr id, IntPtr key);
    [StructLayout(LayoutKind.Sequential)] struct MouseEvent { public uint Modifiers; public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct KeyEvent { public uint Modifiers; public IntPtr Text; public uint NativeModifiers, Scan, Code; }
    [StructLayout(LayoutKind.Sequential)]
    struct Message { public IntPtr Window; public uint Id; public UIntPtr WParam; public IntPtr LParam; public uint Time; public int X, Y; public uint Private; }
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool PeekMessage(out Message message, IntPtr window, uint min, uint max, uint action);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref Message message);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr DispatchMessage(ref Message message);
    [DllImport("obs-frontend-api.dll", CallingConvention = C)] static extern void kadr_set_owner(IntPtr owner);
    [DllImport("obs-frontend-api.dll", CallingConvention = C)] static extern bool kadr_take_properties_request();

    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static bool TryFrontend(string owner)
    {
        long window;
        long.TryParse(owner, out window);
        if (LoadLibrary(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "ObsFrontend", "obs-frontend-api.dll")) == IntPtr.Zero) return false;
        kadr_set_owner(new IntPtr(window));
        return true;
    }
    static void PumpWindows()
    {
        Message message;
        while (PeekMessage(out message, IntPtr.Zero, 0, 0, 1))
        {
            TranslateMessage(ref message);
            DispatchMessage(ref message);
        }
    }

    static void PublishObject(Stream pipe, object content)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(Json.Serialize(content));
        Publish(pipe, bytes, bytes.Length);
    }

    static string ReadSettings(IntPtr data, bool defaults)
    {
        if (data == IntPtr.Zero) return "{}";
        return ReadUtf8(defaults ? obs_data_get_json_with_defaults(data) : obs_data_get_json(data));
    }

    static object SettingsObject(IntPtr data, bool defaults) { return Json.DeserializeObject(ReadSettings(data, defaults)); }

    static string ReadSourceSettings(IntPtr source, bool defaults)
    {
        var data = obs_source_get_settings(source);
        try { return ReadSettings(data, defaults); }
        finally { if (data != IntPtr.Zero) obs_data_release(data); }
    }

    static List<object> ReadProperties(IntPtr list, int depth = 0)
    {
        var result = new List<object>();
        if (list == IntPtr.Zero || depth > 10) return result;
        IntPtr p = obs_properties_first(list);
        while (p != IntPtr.Zero && result.Count < 350)
        {
            var type = obs_property_get_type(p);
            var field = new Dictionary<string, object> {
                {"name", ReadUtf8(obs_property_name(p))}, {"label", ReadUtf8(obs_property_description(p))},
                {"description", ReadUtf8(obs_property_long_description(p))}, {"kind", type},
                {"visible", obs_property_visible(p)}, {"enabled", obs_property_enabled(p)}
            };
            switch (type)
            {
                case 2:
                    field["min"] = obs_property_int_min(p); field["max"] = obs_property_int_max(p);
                    field["step"] = obs_property_int_step(p); field["style"] = obs_property_int_type(p);
                    field["suffix"] = ReadUtf8(obs_property_int_suffix(p));
                    break;
                case 3:
                    field["min"] = obs_property_float_min(p); field["max"] = obs_property_float_max(p);
                    field["step"] = obs_property_float_step(p); field["style"] = obs_property_float_type(p);
                    field["suffix"] = ReadUtf8(obs_property_float_suffix(p));
                    break;
                case 4:
                    field["style"] = obs_property_text_type(p); field["mono"] = obs_property_text_monospace(p);
                    break;
                case 5:
                    field["style"] = obs_property_path_type(p);
                    field["filter"] = ReadUtf8(obs_property_path_filter(p));
                    break;
                case 6:
                    field["style"] = obs_property_list_type(p);
                    var format = obs_property_list_format(p);
                    var values = new List<object>();
                    uint count = Math.Min(512, obs_property_list_item_count(p).ToUInt32());
                    for (uint index = 0; index < count; index++)
                    {
                        var n = new UIntPtr(index);
                        object value = format == 1 ? (object)obs_property_list_item_int(p, n)
                            : format == 2 ? (object)obs_property_list_item_float(p, n)
                            : format == 4 ? (object)obs_property_list_item_bool(p, n) : ReadUtf8(obs_property_list_item_string(p, n));
                        values.Add(new { label = ReadUtf8(obs_property_list_item_name(p, n)), value = value, disabled = obs_property_list_item_disabled(p, n) });
                    }
                    field["items"] = values;
                    break;
                case 8: field["style"] = obs_property_button_type(p); break;
                case 12:
                    field["style"] = obs_property_group_type(p);
                    field["children"] = ReadProperties(obs_property_group_content(p), depth + 1);
                    break;
            }
            result.Add(field);
            if (!obs_property_next(ref p)) break;
        }
        return result;
    }

    static List<object> SourceHotkeys(IntPtr source, string trigger)
    {
        var keys = new List<object>();
        var reference = obs_source_get_weak_source(source);
        UIntPtr hit = UIntPtr.Zero;
        bool found = false;
        try
        {
            obs_enum_hotkeys(delegate (IntPtr _, UIntPtr id, IntPtr key) {
                if (obs_hotkey_get_registerer_type(key) != 1 || obs_hotkey_get_registerer(key) != reference) return true;
                string name = ReadUtf8(obs_hotkey_get_name(key));
                if (name == trigger) { hit = id; found = true; }
                keys.Add(new { name = name, label = ReadUtf8(obs_hotkey_get_description(key)) });
                return true;
            }, IntPtr.Zero);
            if (found)
            {
                obs_hotkey_enable_callback_rerouting(true);
                try { obs_hotkey_trigger_routed_callback(hit, true); obs_hotkey_trigger_routed_callback(hit, false); }
                finally { obs_hotkey_enable_callback_rerouting(false); }
            }
        }
        finally { if (reference != IntPtr.Zero) obs_weak_source_release(reference); }
        return keys;
    }

    static T Value<T>(Dictionary<string, object> values, string key, T fallback)
    {
        object value;
        return values.TryGetValue(key, out value) && value != null ? (T)Convert.ChangeType(value, typeof(T)) : fallback;
    }

    static void ExecuteCommand(Stream pipe, IntPtr source, string line, bool frontend)
    {
        int serial = 0;
        try
        {
            var request = Json.Deserialize<Dictionary<string, object>>(line);
            serial = Value(request, "serial", 0);
            string kind = Value(request, "kind", "");
            bool up = Value(request, "up", false);
            var modifiers = Value(request, "modifiers", 0U);
            switch (kind)
            {
                case "focus": obs_source_send_focus(source, Value(request, "focus", false)); return;
                case "move":
                case "click":
                case "wheel":
                    var mouse = new MouseEvent { Modifiers = modifiers,
                        X = (int)(Value(request, "x", 0.0) * obs_source_get_width(source)),
                        Y = (int)(Value(request, "y", 0.0) * obs_source_get_height(source)) };
                    if (kind == "move") obs_source_send_mouse_move(source, ref mouse, Value(request, "leave", false));
                    if (kind == "click") obs_source_send_mouse_click(source, ref mouse, Value(request, "button", 0), up, Value(request, "count", 1U));
                    if (kind == "wheel") obs_source_send_mouse_wheel(source, ref mouse, Value(request, "dx", 0), Value(request, "dy", 0));
                    return;
                case "key":
                    var text = Utf8(Value(request, "text", ""));
                    var pinned = GCHandle.Alloc(text, GCHandleType.Pinned);
                    try
                    {
                        var key = new KeyEvent { Modifiers = modifiers, Text = pinned.AddrOfPinnedObject(), Code = Value(request, "code", 0U) };
                        obs_source_send_key_click(source, ref key, up);
                    }
                    finally { pinned.Free(); }
                    return;
                case "hotkey":
                    SourceHotkeys(source, Value(request, "name", ""));
                    return;
            }
            IntPtr properties = obs_source_properties(source);
            IntPtr values = IntPtr.Zero;
            try
            {
                string name = Value(request, "name", "");
                if (kind == "button")
                {
                    IntPtr button = properties != IntPtr.Zero ? obs_properties_get(properties, Utf8(name)) : IntPtr.Zero;
                    if (name == "quick_settings" && !frontend) throw new InvalidOperationException("Native Slime Chat window is unavailable.");
                    if (button == IntPtr.Zero || obs_property_get_type(button) != 8 || !obs_property_enabled(button) || !obs_property_visible(button))
                        throw new InvalidOperationException("Plugin action is unavailable.");
                    obs_property_button_clicked(button, source);
                }
                if (kind == "update" || kind == "draft")
                {
                    values = obs_data_create_from_json(Utf8(Value(request, "settings", "{}")));
                    if (values == IntPtr.Zero) throw new ArgumentException("Invalid source settings.");
                    if (kind == "update") obs_source_reset_settings(source, values);
                    else
                    {
                        IntPtr modified = properties != IntPtr.Zero ? obs_properties_get(properties, Utf8(name)) : IntPtr.Zero;
                        if (modified != IntPtr.Zero) obs_property_modified(modified, values);
                        else if (properties != IntPtr.Zero) obs_properties_apply_settings(properties, values);
                    }
                }
                PublishObject(pipe, new { serial = serial, result = new {
                    properties = ReadProperties(properties),
                    values = kind == "draft" ? SettingsObject(values, true) : Json.DeserializeObject(ReadSourceSettings(source, true)),
                    hotkeys = SourceHotkeys(source, null)
                }});
            }
            finally
            {
                if (properties != IntPtr.Zero) obs_properties_destroy(properties);
                if (values != IntPtr.Zero) obs_data_release(values);
            }
        }
        catch (Exception error)
        {
            if (serial != 0) PublishObject(pipe, new { serial = serial, error = error.Message });
        }
    }
}
