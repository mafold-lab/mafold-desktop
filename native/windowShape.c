// Windows' half of the window's own corners (src/main/windowCorners.ts, ops
// 12-22 「A · 跟 Mac 一样」). Windows 11 rounds a window by a size of its own and
// takes no other, and Windows 10 not at all, so the window is made see-through
// (Electron `transparent`) and its content cut (`View.setBorderRadius`). A
// see-through window is a bare popup in Electron: no shadow, no snapping, no
// maximizing by a double-click, its resize border inside what shows. This gives
// those back:
//
//   dress   the frame's styles, so Windows snaps, maximizes and animates it
//           again; its own drawing of that frame off, and what is under the
//           page kept clear, or the cut corners show white (GitHub's Windows
//           runner, 12-22); and SC_MAXIMIZE past Electron, which drops it for a
//           see-through window.
//   shadow  a layered window the window owns: drawn only outside its shape and
//           never in the mouse's way. Owned, so Windows takes it to another
//           desktop and ends it with the window.
//   grip    the 8 px outside the edges, where every window of Windows resizes:
//           a press there is handed to the window as one on its frame.
//
// Flat (maximized, snapped, full screen) a window has none of it, as Windows
// does with its own.
//
// And the count on its taskbar button (`badge`), which Electron can't hand over
// at the screen's own size.
//
// Node-API by hand, looked up in the running program: no headers to fetch and
// no import library naming node.exe. Built by scripts/build-window-shape.mjs.

#define WIN32_LEAN_AND_MEAN
#undef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <windowsx.h>
#include <dwmapi.h>
#include <shobjidl.h>
#include <uxtheme.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <uchar.h>

// ── the window ──

#define SHADOW 36 /* how far the shadow reaches, in DIP */
#define DROP 8    /* how far it falls */
#define GRIP 8
// Windows grows a window that is opened or put back into its place; the shadow
// is another window, there at once, an empty frame ahead of it (linsky's PC
// 12-23). It waits that out, then comes up over FADES steps.
#define OPENS_MS 220
#define FADE_MS 16
#define FADES 8

typedef struct Shape {
  HWND win, shadow, grip;
  WNDPROC was;
  double corner; // DIP
  // What the shadow's picture and the grip's region were made for.
  int w, h, r;
  UINT dpi;
  int seen; // how far the shadow is up, of FADES; it's on its way there while `coming`
  bool coming;
  struct Shape* next;
} Shape;

static Shape* shapes;
static HINSTANCE self;

static Shape* find(HWND h) {
  for (Shape* s = shapes; s; s = s->next)
    if (s->win == h || s->shadow == h || s->grip == h) return s;
  return NULL;
}

static int px(double dip, UINT dpi) { return (int)lround(dip * dpi / 96.0); }

typedef BOOL(WINAPI* Arranged)(HWND);
static bool arranged(HWND h) {
  static Arranged fn;
  static bool asked;
  if (!asked) {
    asked = true;
    fn = (Arranged)(void*)GetProcAddress(GetModuleHandleW(L"user32.dll"), "IsWindowArranged");
  }
  return fn && fn(h);
}

static bool flat(HWND h) {
  if (IsZoomed(h)) return true;
  RECT r;
  MONITORINFO m = {.cbSize = sizeof m};
  if (!GetWindowRect(h, &r) || !GetMonitorInfoW(MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST), &m)) return false;
  if (arranged(h)) {
    // Placed elsewhere by a program it stays "arranged": snapped has two sides
    // of the work area at least (a quarter, a half, the middle column).
    int by = px(8, GetDpiForWindow(h));
    int sides = (abs(r.left - m.rcWork.left) <= by) + (abs(r.top - m.rcWork.top) <= by) + (abs(r.right - m.rcWork.right) <= by) + (abs(r.bottom - m.rcWork.bottom) <= by);
    if (sides >= 2) return true;
  }
  return r.left <= m.rcMonitor.left && r.top <= m.rcMonitor.top && r.right >= m.rcMonitor.right && r.bottom >= m.rcMonitor.bottom;
}

/** How far (x, y) is outside a w×h box with corners of r; under 0 inside. */
static float outside(float x, float y, float w, float h, float r) {
  float qx = fabsf(x - w / 2) - (w / 2 - r), qy = fabsf(y - h / 2) - (h / 2 - r);
  float ax = qx > 0 ? qx : 0, ay = qy > 0 ? qy : 0;
  float in = qx > qy ? qx : qy;
  return sqrtf(ax * ax + ay * ay) + (in < 0 ? in : 0) - r;
}

static BLENDFUNCTION seen(const Shape* s) { return (BLENDFUNCTION){AC_SRC_OVER, 0, (BYTE)(255 * s->seen / FADES), AC_SRC_ALPHA}; }

static void paint(Shape* s, int w, int h, int r, UINT dpi) {
  int m = px(SHADOW + DROP, dpi), W = w + 2 * m, H = h + 2 * m;
  BITMAPINFO bi = {.bmiHeader = {.biSize = sizeof(BITMAPINFOHEADER), .biWidth = W, .biHeight = -H, .biPlanes = 1, .biBitCount = 32}};
  uint32_t* bits = NULL;
  HBITMAP bmp = CreateDIBSection(NULL, &bi, DIB_RGB_COLORS, (void**)&bits, NULL, 0);
  if (!bmp) return;
  float reach = (float)px(SHADOW, dpi), drop = (float)px(DROP, dpi), line = (float)dpi / 96;
  // Black only, so the picture is its alpha; zeroed by Windows where untouched.
  for (int y = 0; y < H; y++) {
    bool band = y >= m + r && y < m + h - r;
    for (int x = 0; x < W; x++) {
      if (band && x == m) x = m + w; // the window itself
      float fx = x + 0.5f - m, fy = y + 0.5f - m;
      float d = outside(fx, fy, (float)w, (float)h, (float)r);
      if (d <= -0.5f) continue;
      float cover = d >= 0.5f ? 1 : d + 0.5f; // the window's own edge covers the rest
      float t = 1 - outside(fx, fy - drop, (float)w, (float)h, (float)r) / reach;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      float a = 0.26f * t * t * t;
      if (d < line) a += 0.16f * (1 - a);
      bits[(size_t)y * W + x] = (uint32_t)lroundf(a * cover * 255) << 24;
    }
  }
  HDC dc = CreateCompatibleDC(NULL);
  HGDIOBJ old = SelectObject(dc, bmp);
  POINT zero = {0, 0};
  SIZE size = {W, H};
  BLENDFUNCTION blend = seen(s);
  UpdateLayeredWindow(s->shadow, NULL, NULL, &size, dc, &zero, 0, &blend, ULW_ALPHA);
  SelectObject(dc, old);
  DeleteDC(dc);
  DeleteObject(bmp);
}

static void ring(Shape* s, int w, int h, int r, UINT dpi) {
  int g = px(GRIP, dpi);
  // Square outside: a corner is reached for where the window's bounds end, too.
  HRGN out = CreateRectRgn(0, 0, w + 2 * g, h + 2 * g);
  HRGN in = CreateRoundRectRgn(g, g, g + w + 1, g + h + 1, 2 * r, 2 * r);
  CombineRgn(out, out, in, RGN_DIFF);
  DeleteObject(in);
  SetWindowRgn(s->grip, out, FALSE); // the window's from here
}

/** The shadow and the grip where the window is now, or away with it. */
static void follow(Shape* s) {
  HWND h = s->win;
  bool up = s->corner > 0 && IsWindowVisible(h) && !IsIconic(h) && !flat(h);
  const UINT quiet = SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER;
  if (!up) {
    KillTimer(s->shadow, 1);
    s->coming = false;
    s->seen = 0;
    ShowWindow(s->shadow, SW_HIDE);
    ShowWindow(s->grip, SW_HIDE);
    return;
  }
  RECT b;
  GetWindowRect(h, &b);
  UINT dpi = GetDpiForWindow(h);
  int w = b.right - b.left, t = b.bottom - b.top, r = px(s->corner, dpi);
  if (r > w / 2) r = w / 2;
  if (r > t / 2) r = t / 2;
  int m = px(SHADOW + DROP, dpi), g = px(GRIP, dpi);
  bool anew = w != s->w || t != s->h || r != s->r || dpi != s->dpi;
  SetWindowPos(s->shadow, NULL, b.left - m, b.top - m, w + 2 * m, t + 2 * m, quiet | (anew ? 0 : SWP_NOSIZE));
  SetWindowPos(s->grip, NULL, b.left - g, b.top - g, w + 2 * g, t + 2 * g, quiet | (anew ? 0 : SWP_NOSIZE));
  if (anew) {
    s->w = w, s->h = t, s->r = r, s->dpi = dpi;
    paint(s, w, t, r, dpi);
    ring(s, w, t, r, dpi);
  }
  if (!s->seen && !s->coming) s->coming = SetTimer(s->shadow, 1, OPENS_MS, NULL) != 0;
  if (!IsWindowVisible(s->grip)) ShowWindow(s->grip, SW_SHOWNOACTIVATE);
}

/** One step of the shadow coming up. */
static void rise(Shape* s) {
  if (!s->coming) return;
  s->seen++;
  BLENDFUNCTION blend = seen(s);
  UpdateLayeredWindow(s->shadow, NULL, NULL, NULL, NULL, NULL, 0, &blend, ULW_ALPHA);
  if (s->seen == 1) {
    ShowWindow(s->shadow, SW_SHOWNOACTIVATE);
    SetTimer(s->shadow, 1, FADE_MS, NULL);
  }
  if (s->seen < FADES) return;
  s->coming = false;
  KillTimer(s->shadow, 1);
}

/** What Windows keeps under the page, see-through: GDI's black has no alpha. */
static void clear(HWND h) {
  HDC dc = GetDC(h);
  RECT r;
  if (dc && GetClientRect(h, &r)) FillRect(dc, &r, (HBRUSH)GetStockObject(BLACK_BRUSH));
  if (dc) ReleaseDC(h, dc);
}

/** Drawn without the graphics card, before Windows 11: Chromium makes the
 *  window a layered one and hands Windows its picture whole, as large as what
 *  is inside. Windows takes one only as large as the window. */
static bool layered(HWND h) { return (GetWindowLongPtrW(h, GWL_EXSTYLE) & WS_EX_LAYERED) != 0; }

/** Windows has a maximized window reach a frame's width past the screen's
 *  sides, where nothing is drawn: a layered one is then larger outside than
 *  inside, and stays on its last picture, small in the corner. So it gets the
 *  work area to the pixel, without its caption meanwhile: Windows puts one that
 *  has it back past the sides, whoever moves it (Server 2022, 12-24). */
static void fit(HWND h) {
  static bool busy;
  if (busy || IsIconic(h)) return;
  LONG_PTR style = GetWindowLongPtrW(h, GWL_STYLE);
  if (!IsZoomed(h) || !layered(h)) {
    if ((style & WS_CAPTION) != WS_CAPTION) SetWindowLongPtrW(h, GWL_STYLE, style | WS_CAPTION);
    return;
  }
  RECT r;
  MONITORINFO m = {.cbSize = sizeof m};
  if (!GetWindowRect(h, &r) || !GetMonitorInfoW(MonitorFromRect(&r, MONITOR_DEFAULTTONEAREST), &m)) return;
  RECT to = m.rcWork;
  // A taskbar that hides itself takes nothing off the work area, and doesn't
  // come up over a window that covers the screen.
  if (EqualRect(&to, &m.rcMonitor)) to.bottom--;
  if (EqualRect(&r, &to)) return;
  busy = true;
  SetWindowLongPtrW(h, GWL_STYLE, style & ~(LONG_PTR)WS_CAPTION);
  SetWindowPos(h, NULL, to.left, to.top, to.right - to.left, to.bottom - to.top, SWP_NOSENDCHANGING | SWP_FRAMECHANGED | SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_NOACTIVATE);
  busy = false;
}

static LRESULT CALLBACK onWindow(HWND h, UINT msg, WPARAM w, LPARAM l) {
  Shape* s = find(h);
  if (!s) return DefWindowProcW(h, msg, w, l);
  WNDPROC was = s->was;
  // A double-click on what drags the window, Win+Up, the system's menu.
  if (msg == WM_SYSCOMMAND && (w & 0xFFF0) == SC_MAXIMIZE) return DefWindowProcW(h, msg, w, l);
  // No frame drawn, on any occasion: the last two are the theme's own.
  if (msg == WM_NCPAINT || msg == 0x00AE /* WM_NCUAHDRAWCAPTION */ || msg == 0x00AF /* WM_NCUAHDRAWFRAME */) return 0;
  if (msg == WM_NCACTIVATE) l = -1;
  if (msg == WM_ERASEBKGND) {
    clear(h);
    return 1;
  }
  if (msg == WM_NCDESTROY) {
    for (Shape** p = &shapes; *p; p = &(*p)->next)
      if (*p == s) {
        *p = s->next;
        break;
      }
    SetWindowLongPtrW(h, GWLP_WNDPROC, (LONG_PTR)was);
    free(s); // the two it owned went before it
    return CallWindowProcW(was, h, msg, w, l);
  }
  // All of a maximized layered window is its inside: Chromium takes off it the
  // frame past the screen, which `fit` does away with.
  bool whole = msg == WM_NCCALCSIZE && w && IsZoomed(h) && layered(h);
  RECT all = whole ? ((NCCALCSIZE_PARAMS*)l)->rgrc[0] : (RECT){0};
  LRESULT r = CallWindowProcW(was, h, msg, w, l);
  if (whole) ((NCCALCSIZE_PARAMS*)l)->rgrc[0] = all;
  if (msg == WM_WINDOWPOSCHANGED) fit(h);
  if (msg == WM_SIZE) {
    // Before Windows 11 a window that was maximized isn't see-through any more,
    // its cut corners black, until told again.
    DwmExtendFrameIntoClientArea(h, &(MARGINS){-1, -1, -1, -1});
    clear(h);
  }
  if ((msg == WM_WINDOWPOSCHANGED || msg == WM_SHOWWINDOW || msg == WM_EXITSIZEMOVE || msg == WM_DPICHANGED) && (s = find(h)) && s->shadow) follow(s);
  return r;
}

static LRESULT CALLBACK onOwned(HWND h, UINT msg, WPARAM w, LPARAM l) {
  Shape* s = find(h);
  if (s && h == s->grip) {
    if (msg == WM_NCHITTEST) {
      RECT b;
      GetWindowRect(s->win, &b);
      int x = GET_X_LPARAM(l), y = GET_Y_LPARAM(l), c = s->r > 0 ? s->r : 1;
      bool left = x < b.left + c, right = x >= b.right - c, top = y < b.top + c, bottom = y >= b.bottom - c;
      if (top && left) return HTTOPLEFT;
      if (top && right) return HTTOPRIGHT;
      if (bottom && left) return HTBOTTOMLEFT;
      if (bottom && right) return HTBOTTOMRIGHT;
      return y < b.top ? HTTOP : y >= b.bottom ? HTBOTTOM : x < b.left ? HTLEFT : HTRIGHT;
    }
    if (msg == WM_NCLBUTTONDOWN && w >= HTLEFT && w <= HTBOTTOMRIGHT) {
      HWND win = s->win;
      SetForegroundWindow(win);
      ReleaseCapture();
      // SC_SIZE counts the sides as HTLEFT… does, from 1; returns once let go.
      DefWindowProcW(win, WM_SYSCOMMAND, SC_SIZE | (w - HTLEFT + 1), l);
      return 0;
    }
    if (msg == WM_NCLBUTTONDBLCLK || msg == WM_NCRBUTTONDOWN || msg == WM_NCRBUTTONUP) return 0;
  }
  if (msg == WM_TIMER && s && h == s->shadow) {
    rise(s);
    return 0;
  }
  // Minimized and back, Windows hides and shows what the window owns by itself,
  // the latter after the window is back and whatever it is back as: the frame of
  // the floating window over the maximized one, and on the desktop once that is
  // put away (linsky's PC 12-23). When these two show is `follow`'s alone.
  if (msg == WM_SHOWWINDOW && l) return 0;
  if (msg == WM_MOUSEACTIVATE) return MA_NOACTIVATE;
  return DefWindowProcW(h, msg, w, l);
}

static HWND owned(HWND win, DWORD ex) {
  return CreateWindowExW(WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | ex, L"MafoldWindowShape", L"", WS_POPUP, 0, 0, 0, 0, win, NULL, self, NULL);
}

static bool dress(HWND h) {
  Shape* had = find(h);
  if (had) return had->shadow && had->grip;
  static bool made;
  if (!made) {
    WNDCLASSW c = {.lpfnWndProc = onOwned, .hInstance = self, .hCursor = LoadCursorW(NULL, (LPCWSTR)IDC_ARROW), .lpszClassName = L"MafoldWindowShape"};
    made = RegisterClassW(&c) != 0;
    if (!made) return false;
  }
  Shape* s = calloc(1, sizeof *s);
  if (!s) return false;
  s->win = h;
  int off = DWMNCRP_DISABLED;
  DwmSetWindowAttribute(h, DWMWA_NCRENDERING_POLICY, &off, sizeof off);
  // Windows 11's own line and corners; Windows 10 knows neither.
  DWORD none = 0xFFFFFFFE, square = 1;
  DwmSetWindowAttribute(h, 34 /* DWMWA_BORDER_COLOR */, &none, sizeof none);
  DwmSetWindowAttribute(h, 33 /* DWMWA_WINDOW_CORNER_PREFERENCE */, &square, sizeof square);
  s->next = shapes;
  shapes = s;
  s->was = (WNDPROC)SetWindowLongPtrW(h, GWLP_WNDPROC, (LONG_PTR)onWindow);
  // The theme cuts a captioned window's top corners by itself.
  SetWindowTheme(h, L"", L"");
  SetWindowLongPtrW(h, GWL_STYLE, GetWindowLongPtrW(h, GWL_STYLE) | WS_CAPTION | WS_THICKFRAME | WS_MAXIMIZEBOX | WS_MINIMIZEBOX);
  SetWindowPos(h, NULL, 0, 0, 0, 0, SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
  DwmSetWindowAttribute(h, DWMWA_NCRENDERING_POLICY, &off, sizeof off);
  clear(h);
  s->shadow = owned(h, WS_EX_TRANSPARENT);
  s->grip = owned(h, 0);
  // Nothing to see, all there for the mouse.
  if (s->grip) SetLayeredWindowAttributes(s->grip, 0, 1, LWA_ALPHA);
  return s->shadow && s->grip;
}

// ── the count on the taskbar button ──

/** RGBA, straight, as an icon of `size`×`size`: an icon's colours aren't
 *  multiplied by their alpha, or its soft edge comes out grey. */
static HICON icon(const uint8_t* rgba, int size) {
  BITMAPINFO bi = {.bmiHeader = {.biSize = sizeof(BITMAPINFOHEADER), .biWidth = size, .biHeight = -size, .biPlanes = 1, .biBitCount = 32}};
  uint32_t* bits = NULL;
  HBITMAP color = CreateDIBSection(NULL, &bi, DIB_RGB_COLORS, (void**)&bits, NULL, 0);
  HBITMAP mask = CreateBitmap(size, size, 1, 1, NULL);
  HICON made = NULL;
  if (color && mask) {
    for (int i = 0; i < size * size; i++, rgba += 4) bits[i] = (uint32_t)rgba[3] << 24 | (uint32_t)rgba[0] << 16 | (uint32_t)rgba[1] << 8 | rgba[2];
    HDC dc = CreateCompatibleDC(NULL);
    HGDIOBJ old = SelectObject(dc, mask);
    PatBlt(dc, 0, 0, size, size, BLACKNESS); // the alpha says it all
    SelectObject(dc, old);
    DeleteDC(dc);
    made = CreateIconIndirect(&(ICONINFO){.fIcon = TRUE, .hbmMask = mask, .hbmColor = color});
  }
  if (color) DeleteObject(color);
  if (mask) DeleteObject(mask);
  return made;
}

/** Electron's setOverlayIcon shrinks any picture to 16×16, which Windows then
 *  blows up to the screen's scale, and hands it over with its colours already
 *  multiplied by their alpha: smeared, in a grey ring (linsky's PC 12-25). */
static bool badge(HWND h, const uint8_t* rgba, int size, const wchar_t* says) {
  static const CLSID list = {0x56FDF344, 0xFD6D, 0x11D0, {0x95, 0x8A, 0x00, 0x60, 0x97, 0xC9, 0xA0, 0x90}};
  static const IID list3 = {0xEA1AFB91, 0x9E28, 0x4B86, {0x90, 0xE9, 0x9E, 0x9F, 0x8A, 0x5E, 0xEF, 0xAF}};
  static ITaskbarList3* bar;
  if (!bar) {
    if (FAILED(CoCreateInstance(&list, NULL, CLSCTX_INPROC_SERVER, &list3, (void**)&bar))) return bar = NULL, false;
    if (FAILED(bar->lpVtbl->HrInit(bar))) return bar->lpVtbl->Release(bar), bar = NULL, false;
  }
  HICON made = icon(rgba, size);
  if (!made) return false;
  bool ok = SUCCEEDED(bar->lpVtbl->SetOverlayIcon(bar, h, made, says));
  DestroyIcon(made); // the taskbar keeps a copy
  return ok;
}

// ── Node-API ──

typedef struct napi_env__* napi_env;
typedef struct napi_value__* napi_value;
typedef struct napi_callback_info__* napi_callback_info;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
#define NAPI(X)                                                                                  \
  X(napi_create_function, (napi_env, const char*, size_t, napi_callback, void*, napi_value*))    \
  X(napi_set_named_property, (napi_env, napi_value, const char*, napi_value))                    \
  X(napi_get_cb_info, (napi_env, napi_callback_info, size_t*, napi_value*, napi_value*, void**)) \
  X(napi_get_buffer_info, (napi_env, napi_value, void**, size_t*))                               \
  X(napi_get_value_double, (napi_env, napi_value, double*))                                      \
  X(napi_get_value_string_utf16, (napi_env, napi_value, char16_t*, size_t, size_t*))             \
  X(napi_get_boolean, (napi_env, bool, napi_value*))                                             \
  X(napi_create_double, (napi_env, double, napi_value*))                                         \
  X(napi_create_array_with_length, (napi_env, size_t, napi_value*))                              \
  X(napi_set_element, (napi_env, napi_value, uint32_t, napi_value))
#define DECLARE(name, args) static int(*name) args;
NAPI(DECLARE)

/** (handle, number?): `handle` is BaseWindow.getNativeWindowHandle(). */
static HWND window(napi_env env, napi_callback_info info, double* n) {
  size_t argc = 2, length = 0;
  napi_value argv[2];
  void* data = NULL;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) || argc < 1 || napi_get_buffer_info(env, argv[0], &data, &length) || length != sizeof(HWND)) return NULL;
  if (n && (argc < 2 || napi_get_value_double(env, argv[1], n))) return NULL;
  HWND h = *(HWND*)data;
  return IsWindow(h) && GetWindowThreadProcessId(h, NULL) == GetCurrentThreadId() ? h : NULL;
}
static napi_value yes(napi_env env, bool v) {
  napi_value r = NULL;
  napi_get_boolean(env, v, &r);
  return r;
}

/** cut(handle, corner): dressed, with the shadow of that corner; 0 for none. */
static napi_value jsCut(napi_env env, napi_callback_info info) {
  double corner = 0;
  HWND h = window(env, info, &corner);
  if (!h || !dress(h)) return yes(env, false);
  Shape* s = find(h);
  s->corner = corner;
  follow(s);
  return yes(env, true);
}
/** flat(handle): 2 maximized, 1 snapped or full screen, 0 neither. */
static napi_value jsFlat(napi_env env, napi_callback_info info) {
  HWND h = window(env, info, NULL);
  napi_value r = NULL;
  napi_create_double(env, !h || !flat(h) ? 0 : IsZoomed(h) ? 2 : 1, &r);
  return r;
}
/** zoom(handle, on): maximized (1) / back (0), Windows' own way; -1: no longer
 *  counted as maximized, where it is, for whoever places it next. */
static napi_value jsZoom(napi_env env, napi_callback_info info) {
  double on = 0;
  HWND h = window(env, info, &on);
  if (h && on < 0) SetWindowLongPtrW(h, GWL_STYLE, GetWindowLongPtrW(h, GWL_STYLE) & ~(LONG_PTR)WS_MAXIMIZE);
  else if (h) ShowWindow(h, on ? SW_MAXIMIZE : SW_RESTORE);
  return yes(env, h != NULL);
}
/** normal(handle): [x, y, width, height] it goes back to, in screen pixels. */
static napi_value jsNormal(napi_env env, napi_callback_info info) {
  HWND h = window(env, info, NULL);
  WINDOWPLACEMENT p = {.length = sizeof p};
  MONITORINFO m = {.cbSize = sizeof m};
  if (!h || !GetWindowPlacement(h, &p) || !GetMonitorInfoW(MonitorFromRect(&p.rcNormalPosition, MONITOR_DEFAULTTONEAREST), &m)) return yes(env, false);
  RECT r = p.rcNormalPosition; // counted from the work area
  int dx = m.rcWork.left - m.rcMonitor.left, dy = m.rcWork.top - m.rcMonitor.top;
  double v[4] = {r.left + dx, r.top + dy, r.right - r.left, r.bottom - r.top};
  napi_value out = NULL;
  napi_create_array_with_length(env, 4, &out);
  for (uint32_t i = 0; i < 4; i++) {
    napi_value n;
    napi_create_double(env, v[i], &n);
    napi_set_element(env, out, i, n);
  }
  return out;
}

/** badge(handle, rgba, size, says): the picture on its taskbar button, straight
 *  RGBA of size×size, and what a screen reader reads out for it. */
static napi_value jsBadge(napi_env env, napi_callback_info info) {
  size_t argc = 4, length = 0, said = 0;
  napi_value argv[4];
  void* data = NULL;
  double size = 0;
  char16_t says[128] = {0};
  HWND h = window(env, info, NULL);
  if (!h || napi_get_cb_info(env, info, &argc, argv, NULL, NULL) || argc < 4) return yes(env, false);
  if (napi_get_buffer_info(env, argv[1], &data, &length) || napi_get_value_double(env, argv[2], &size) || napi_get_value_string_utf16(env, argv[3], says, 128, &said)) return yes(env, false);
  if (!(size >= 1 && size <= 256) || length != (size_t)size * (size_t)size * 4) return yes(env, false);
  return yes(env, badge(h, data, (int)size, (const wchar_t*)says));
}

__declspec(dllexport) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  HMODULE host = GetModuleHandleW(NULL);
#define LOOK_UP(name, args)                                          \
  if (!(name = (int(*) args)(void*)GetProcAddress(host, #name))) return exports;
  NAPI(LOOK_UP)
  const struct {
    const char* name;
    napi_callback fn;
  } fns[] = {{"cut", jsCut}, {"flat", jsFlat}, {"zoom", jsZoom}, {"normal", jsNormal}, {"badge", jsBadge}};
  for (size_t i = 0; i < sizeof fns / sizeof *fns; i++) {
    napi_value f;
    if (!napi_create_function(env, fns[i].name, (size_t)-1, fns[i].fn, NULL, &f)) napi_set_named_property(env, exports, fns[i].name, f);
  }
  return exports;
}

BOOL WINAPI DllMain(HINSTANCE h, DWORD why, LPVOID r) {
  (void)why, (void)r;
  self = h;
  return TRUE;
}
