#define WIN32_LEAN_AND_MEAN
#include <windows.h>

static HWND owner;
static volatile LONG show_properties;

__declspec(dllexport) void kadr_set_owner(HWND window)
{
    owner = IsWindow(window) ? window : GetDesktopWindow();
}

__declspec(dllexport) HWND obs_frontend_get_main_window_handle(void)
{
    return owner;
}

__declspec(dllexport) void obs_frontend_open_source_properties(void *source)
{
    if (source) InterlockedExchange(&show_properties, 1);
}

__declspec(dllexport) BOOL kadr_take_properties_request(void)
{
    return InterlockedExchange(&show_properties, 0) != 0;
}
