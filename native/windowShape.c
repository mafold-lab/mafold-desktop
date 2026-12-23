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
//           never in the mouse's way. Owned, so Windows minimizes it, takes it
//           to another desktop and ends it with the window.
//   grip    the 8 px outside the edges, where every window of Windows resizes:
//           a press there is handed to the window as one on its frame.
//   glass   the title bar (src/main/windowsBar.ts, ops 12-23) stands behind the
//           window's body and above it, narrower, with corners of its own, and
//           what is behind it shows blurred: a window of just that shape
//           (windowGlass.cc) stands right behind this one. Not owned — Windows
//           keeps what a window owns in front of it.
//
// Flat (maximized, snapped, full screen) a window has no shadow and no grip, as
// Windows does with its own, and the glass is square and as wide as it is.
//
// Node-API by hand, looked up in the running program: no headers to fetch and
// no import library naming node.exe. Built by scripts/build-window-shape.mjs.

#define WIN32_LEAN_AND_MEAN
#undef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <windowsx.h>
#include <dwmapi.h>
#include <uxtheme.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>

// ── the window ──

#define SHADOW 36 /* how far the shadow reaches, in DIP */
#define DROP 8    /* how far it falls */
#define GRIP 8

typedef struct Shape {
  HWND win, shadow, grip, glass;
  WNDPROC was;
  HWINEVENTHOOK cloaks;
  double corner; // DIP
  // The title bar: how much of it shows, how much narrower each side, its
  // corner. No height, no bar.
  double barH, barSide, barCorner; // DIP
  RECT glassAt; // the glass's shape now: its size, its corner
  // What the shadow's picture and the grip's region were made for.
  int w, h, r;
  UINT dpi;
  bool up;
  struct Shape* next;
} Shape;

static Shape* shapes;
static HINSTANCE self;

static Shape* find(HWND h) {
  for (Shape* s = shapes; s; s = s->next)
    if (s->win == h || s->shadow == h || s->grip == h || s->glass == h) return s;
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

/** The title bar in px in a window of dpi: how much shows, how narrower, its corner. */
typedef struct Bar {
  int h, side, r;
} Bar;
static Bar bar(const Shape* s, UINT dpi) { return (Bar){px(s->barH, dpi), px(s->barSide, dpi), px(s->barCorner, dpi)}; }

/** How far (x, y) is outside a w×h window: its body, and the bar above it. */
static float beyond(float x, float y, int w, int h, int r, Bar b) {
  float body = outside(x, y - b.h, (float)w, (float)(h - b.h), (float)r);
  if (!b.h) return body;
  // Its lower end is behind the body.
  float top = outside(x - b.side, y, (float)(w - 2 * b.side), (float)(b.h + r + 2 * b.r), (float)b.r);
  return top < body ? top : body;
}

static void paint(Shape* s, int w, int h, int r, UINT dpi) {
  int m = px(SHADOW + DROP, dpi), W = w + 2 * m, H = h + 2 * m;
  BITMAPINFO bi = {.bmiHeader = {.biSize = sizeof(BITMAPINFOHEADER), .biWidth = W, .biHeight = -H, .biPlanes = 1, .biBitCount = 32}};
  uint32_t* bits = NULL;
  HBITMAP bmp = CreateDIBSection(NULL, &bi, DIB_RGB_COLORS, (void**)&bits, NULL, 0);
  if (!bmp) return;
  float reach = (float)px(SHADOW, dpi), drop = (float)px(DROP, dpi), line = (float)dpi / 96;
  Bar b = bar(s, dpi);
  // Black only, so the picture is its alpha; zeroed by Windows where untouched.
  for (int y = 0; y < H; y++) {
    bool band = y >= m + b.h + r && y < m + h - r;
    for (int x = 0; x < W; x++) {
      if (band && x == m) x = m + w; // the window itself
      float fx = x + 0.5f - m, fy = y + 0.5f - m;
      float d = beyond(fx, fy, w, h, r, b);
      if (d <= -0.5f) continue;
      float cover = d >= 0.5f ? 1 : d + 0.5f; // the window's own edge covers the rest
      float t = 1 - beyond(fx, fy - drop, w, h, r, b) / reach;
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
  BLENDFUNCTION blend = {AC_SRC_OVER, 0, 255, AC_SRC_ALPHA};
  UpdateLayeredWindow(s->shadow, NULL, NULL, &size, dc, &zero, 0, &blend, ULW_ALPHA);
  SelectObject(dc, old);
  DeleteDC(dc);
  DeleteObject(bmp);
}

static void ring(Shape* s, int w, int h, int r, UINT dpi) {
  int g = px(GRIP, dpi);
  // Square outside: a corner is reached for where the window's bounds end, too.
  HRGN out = CreateRectRgn(0, 0, w + 2 * g, h + 2 * g);
  Bar b = bar(s, dpi);
  HRGN in = CreateRoundRectRgn(g, g + b.h, g + w + 1, g + h + 1, 2 * r, 2 * r);
  CombineRgn(out, out, in, RGN_DIFF);
  DeleteObject(in);
  if (b.h) {
    in = CreateRoundRectRgn(g + b.side, g, g + w - b.side + 1, g + b.h + r + 2 * b.r, 2 * b.r, 2 * b.r);
    CombineRgn(out, out, in, RGN_DIFF);
    DeleteObject(in);
  }
  SetWindowRgn(s->grip, out, FALSE); // the window's from here
}

/** On another of Windows' desktops: "visible" all the same. */
static bool cloaked(HWND h) {
  DWORD on = 0;
  return SUCCEEDED(DwmGetWindowAttribute(h, DWMWA_CLOAKED, &on, sizeof on)) && on;
}

static void (*glassShape)(HWND, int, int, int);

/** The glass right behind the window's title bar, or away with it. */
static void lay(Shape* s) {
  HWND h = s->win;
  if (!s->glass) return;
  if (!(s->barH > 0) || !IsWindowVisible(h) || IsIconic(h) || cloaked(h)) {
    ShowWindow(s->glass, SW_HIDE);
    return;
  }
  UINT dpi = GetDpiForWindow(h);
  Bar b = bar(s, dpi);
  // Maximized the window's bounds hang over the screen's edges.
  RECT c;
  GetClientRect(h, &c);
  MapWindowPoints(h, NULL, (POINT*)&c, 2);
  bool square = s->corner <= 0 || flat(h);
  int side = square ? 0 : b.side, r = square ? 0 : b.r;
  int w = c.right - c.left - 2 * side, t = b.h + (square ? 0 : px(s->corner, dpi));
  RECT at = {w, t, r, 0};
  if (!EqualRect(&at, &s->glassAt)) {
    s->glassAt = at;
    glassShape(s->glass, w, t, r);
  }
  SetWindowPos(s->glass, h, c.left + side, c.top, w, t, SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW);
}

/** The shadow, the grip and the glass where the window is now, or away with it. */
static void follow(Shape* s) {
  HWND h = s->win;
  lay(s);
  bool up = s->corner > 0 && IsWindowVisible(h) && !IsIconic(h) && !flat(h);
  const UINT quiet = SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER;
  if (!up) {
    if (s->up) {
      ShowWindow(s->shadow, SW_HIDE);
      ShowWindow(s->grip, SW_HIDE);
    }
    s->up = false;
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
  if (!s->up) {
    ShowWindow(s->shadow, SW_SHOWNOACTIVATE);
    ShowWindow(s->grip, SW_SHOWNOACTIVATE);
    s->up = true;
  }
}

/** What Windows keeps under the page, see-through: GDI's black has no alpha. */
static void clear(HWND h) {
  HDC dc = GetDC(h);
  RECT r;
  if (dc && GetClientRect(h, &r)) FillRect(dc, &r, (HBRUSH)GetStockObject(BLACK_BRUSH));
  if (dc) ReleaseDC(h, dc);
}

/** The window went to another of Windows' desktops, or came back: neither moves it. */
static void CALLBACK onCloak(HWINEVENTHOOK hook, DWORD ev, HWND h, LONG object, LONG child, DWORD thread, DWORD at) {
  (void)hook, (void)ev, (void)child, (void)thread, (void)at;
  Shape* s = object == OBJID_WINDOW ? find(h) : NULL;
  if (s && s->win == h) lay(s);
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
    if (s->cloaks) UnhookWinEvent(s->cloaks);
    if (s->glass) DestroyWindow(s->glass);
    free(s); // the two it owned went before it
    return CallWindowProcW(was, h, msg, w, l);
  }
  LRESULT r = CallWindowProcW(was, h, msg, w, l);
  if (msg == WM_SIZE) clear(h);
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

/** A glass of windowGlass.cc's, where that module is loaded and Windows can. */
static HWND makeGlass(void) {
  HMODULE m = GetModuleHandleW(L"windowGlass.node");
  HWND (*make)(void) = m ? (HWND(*)(void))(void*)GetProcAddress(m, "mafoldGlass") : NULL;
  glassShape = m ? (void (*)(HWND, int, int, int))(void*)GetProcAddress(m, "mafoldGlassShape") : NULL;
  return make && glassShape ? make() : NULL;
}

/** The bar's height, side and corner; the glass made the first time there is one. */
static void dressBar(Shape* s, double h, double side, double corner) {
  s->barH = h, s->barSide = side, s->barCorner = corner;
  if (h > 0 && !s->glass) {
    s->glass = makeGlass();
    if (s->glass) s->cloaks = SetWinEventHook(0x8017 /* EVENT_OBJECT_CLOAKED */, 0x8018, NULL, onCloak, GetCurrentProcessId(), GetCurrentThreadId(), WINEVENT_OUTOFCONTEXT);
  }
  s->w = 0; // the shadow and the grip anew
  follow(s);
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
  X(napi_get_boolean, (napi_env, bool, napi_value*))                                             \
  X(napi_create_double, (napi_env, double, napi_value*))                                         \
  X(napi_create_array_with_length, (napi_env, size_t, napi_value*))                              \
  X(napi_set_element, (napi_env, napi_value, uint32_t, napi_value))
#define DECLARE(name, args) static int(*name) args;
NAPI(DECLARE)

/** (handle, …`count` numbers): `handle` is BaseWindow.getNativeWindowHandle(). */
static HWND window(napi_env env, napi_callback_info info, double* n, size_t count) {
  size_t argc = 4, length = 0;
  napi_value argv[4];
  void* data = NULL;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) || argc < 1 || napi_get_buffer_info(env, argv[0], &data, &length) || length != sizeof(HWND)) return NULL;
  if (argc < 1 + count) return NULL;
  for (size_t i = 0; i < count; i++)
    if (napi_get_value_double(env, argv[1 + i], n + i)) return NULL;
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
  HWND h = window(env, info, &corner, 1);
  if (!h || !dress(h)) return yes(env, false);
  Shape* s = find(h);
  s->corner = corner;
  follow(s);
  return yes(env, true);
}
/** bar(handle, height, side, corner): of a window `cut` has dressed; height 0 for none. */
static napi_value jsBar(napi_env env, napi_callback_info info) {
  double n[3];
  HWND h = window(env, info, n, 3);
  Shape* s = h ? find(h) : NULL;
  if (s) dressBar(s, n[0], n[1], n[2]);
  return yes(env, s && (s->glass || n[0] <= 0));
}
/** flat(handle): 2 maximized, 1 snapped or full screen, 0 neither. */
static napi_value jsFlat(napi_env env, napi_callback_info info) {
  HWND h = window(env, info, NULL, 0);
  napi_value r = NULL;
  napi_create_double(env, !h || !flat(h) ? 0 : IsZoomed(h) ? 2 : 1, &r);
  return r;
}
/** zoom(handle, on): maximized / back, Windows' own way. */
static napi_value jsZoom(napi_env env, napi_callback_info info) {
  double on = 0;
  HWND h = window(env, info, &on, 1);
  if (h) ShowWindow(h, on ? SW_MAXIMIZE : SW_RESTORE);
  return yes(env, h != NULL);
}
/** normal(handle): [x, y, width, height] it goes back to, in screen pixels. */
static napi_value jsNormal(napi_env env, napi_callback_info info) {
  HWND h = window(env, info, NULL, 0);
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

__declspec(dllexport) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  HMODULE host = GetModuleHandleW(NULL);
#define LOOK_UP(name, args)                                          \
  if (!(name = (int(*) args)(void*)GetProcAddress(host, #name))) return exports;
  NAPI(LOOK_UP)
  const struct {
    const char* name;
    napi_callback fn;
  } fns[] = {{"cut", jsCut}, {"bar", jsBar}, {"flat", jsFlat}, {"zoom", jsZoom}, {"normal", jsNormal}};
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
