// What is behind the title bar of Windows' main window, blurred (ops 12-23;
// src/main/windowsBar.ts). A window of its own right behind the main one, of
// just the bar's shape: a page can't blur the desktop, and in the main window
// Windows would draw the blur over the page (GitHub's Windows runner, 12-23,
// Chromium drawing without a graphics card).
//
// The brush is the one Windows' own acrylic is made with (HostBackdropBrush).
// The older call, SetWindowCompositionAttribute, keeps no round corners on
// Windows 11: its square ones stood out black there. Where Windows has its
// effects off, the brush is black — the bar over it is then drawn solid
// (`prefers-reduced-transparency`, windowsBarPlan.ts).
//
// windowShape.c places it, in step with the window: it looks these two exports
// up in this module. Apart from it because the brush is C++/WinRT, which needs
// Microsoft's compiler (scripts/build-window-shape.mjs); without this module the
// bar is on the desktop as it is.

#define WIN32_LEAN_AND_MEAN
#undef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <dwmapi.h>
#include <DispatcherQueue.h>
#include <memory>
#include <windows.ui.composition.interop.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Foundation.Numerics.h>
#include <winrt/Windows.System.h>
#include <winrt/Windows.UI.Composition.h>
#include <winrt/Windows.UI.Composition.Desktop.h>

using namespace winrt;
using namespace winrt::Windows::UI::Composition;
namespace interop = ABI::Windows::UI::Composition::Desktop;

namespace {

HINSTANCE self;

struct Glass {
  Desktop::DesktopWindowTarget target{nullptr};
  SpriteVisual visual{nullptr};
  CompositionRoundedRectangleGeometry shape{nullptr};
};

/** One for the thread, kept for good: Electron's main one pumps its messages. */
Compositor& compositor() {
  static winrt::Windows::System::DispatcherQueueController queue{nullptr};
  static Compositor made{nullptr};
  if (!made) {
    if (!winrt::Windows::System::DispatcherQueue::GetForCurrentThread()) {
      auto create = reinterpret_cast<HRESULT(WINAPI*)(DispatcherQueueOptions, PDISPATCHERQUEUECONTROLLER*)>(GetProcAddress(LoadLibraryW(L"CoreMessaging.dll"), "CreateDispatcherQueueController"));
      if (!create) throw_hresult(E_NOTIMPL);
      check_hresult(create({sizeof(DispatcherQueueOptions), DQTYPE_THREAD_CURRENT, DQTAT_COM_NONE}, reinterpret_cast<PDISPATCHERQUEUECONTROLLER*>(put_abi(queue))));
    }
    made = Compositor();
  }
  return made;
}

LRESULT CALLBACK onGlass(HWND h, UINT msg, WPARAM w, LPARAM l) {
  if (msg == WM_NCHITTEST) return HTTRANSPARENT;
  if (msg == WM_MOUSEACTIVATE) return MA_NOACTIVATE;
  if (msg == WM_NCDESTROY) {
    delete reinterpret_cast<Glass*>(SetWindowLongPtrW(h, GWLP_USERDATA, 0));
  }
  return DefWindowProcW(h, msg, w, l);
}

} // namespace

/** The window, hidden, nothing in it yet; NULL where Windows can't. */
extern "C" __declspec(dllexport) HWND mafoldGlass() {
  static ATOM kind;
  if (!kind) {
    WNDCLASSW c{};
    c.lpfnWndProc = onGlass;
    c.hInstance = self;
    c.lpszClassName = L"MafoldWindowGlass";
    kind = RegisterClassW(&c);
  }
  HWND h = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_NOREDIRECTIONBITMAP, L"MafoldWindowGlass", L"", WS_POPUP, 0, 0, 0, 0, nullptr, nullptr, self, nullptr);
  if (!h) return nullptr;
  try {
    // Windows 11 asks for this; 10 doesn't know it and doesn't need it.
    BOOL yes = TRUE;
    DwmSetWindowAttribute(h, 17 /* DWMWA_USE_HOSTBACKDROPBRUSH */, &yes, sizeof yes);
    auto& c = compositor();
    auto g = std::make_unique<Glass>();
    check_hresult(c.as<interop::ICompositorDesktopInterop>()->CreateDesktopWindowTarget(h, false, reinterpret_cast<interop::IDesktopWindowTarget**>(put_abi(g->target))));
    g->visual = c.CreateSpriteVisual();
    g->visual.Brush(c.CreateHostBackdropBrush());
    g->shape = c.CreateRoundedRectangleGeometry();
    g->visual.Clip(c.CreateGeometricClip(g->shape));
    g->target.Root(g->visual);
    SetWindowLongPtrW(h, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(g.release()));
    return h;
  } catch (...) {
    DestroyWindow(h);
    return nullptr;
  }
}

/** w×h px, its two upper corners r round. */
extern "C" __declspec(dllexport) void mafoldGlassShape(HWND h, int w, int t, int r) {
  auto g = reinterpret_cast<Glass*>(GetWindowLongPtrW(h, GWLP_USERDATA));
  if (!g) return;
  try {
    // The lower two are past the window's end.
    winrt::Windows::Foundation::Numerics::float2 size{static_cast<float>(w), static_cast<float>(t + 2 * r)};
    g->visual.Size(size);
    g->shape.Size(size);
    g->shape.CornerRadius({static_cast<float>(r), static_cast<float>(r)});
  } catch (...) {
  }
}

/** Loaded as Node's modules are; it has nothing for JavaScript. */
extern "C" __declspec(dllexport) void* napi_register_module_v1(void*, void* exports) { return exports; }

BOOL WINAPI DllMain(HINSTANCE h, DWORD, LPVOID) {
  self = h;
  return TRUE;
}
