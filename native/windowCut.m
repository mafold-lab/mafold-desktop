// The one call Electron doesn't make: cutting a whole window in macOS's own
// continuous corner, the curve the system draws its own shapes with (ops 11-07:
// a plain circle looks odd next to them). `View.setBorderRadius` does circles
// only, and one view at a time.
//
// It cuts the layer of the window's content view, which holds everything the
// shell puts in the window, so the page, the title bar and the loading cover
// stand in one shape, and what's outside it is see-through (windowCorners.ts
// has why the window is see-through, and which windows are).
//
// `shape` tells macOS the same corner, so that it draws the window's shadow
// from it rather than from the window's pixels (windowCorners.ts has when).

#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/message.h>
#import <objc/runtime.h>
#include <node_api.h>

// Both calls take (handle, radius): `handle` is BaseWindow.getNativeWindowHandle(),
// which holds the content view's NSView*; radius 0 leaves the system's corners.
static NSView* readArgs(napi_env env, napi_callback_info info, double* radius) {
  size_t argc = 2;
  napi_value argv[2];
  void* data = NULL;
  size_t length = 0;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) == napi_ok && argc == 2 &&
      napi_get_buffer_info(env, argv[0], &data, &length) == napi_ok && length == sizeof(void*) &&
      napi_get_value_double(env, argv[1], radius) == napi_ok) {
    return (__bridge NSView*)*(void**)data;
  }
  return nil;
}

static napi_value answer(napi_env env, bool done) {
  napi_value result = NULL;
  napi_get_boolean(env, done, &result);
  return result;
}

// cut(handle, radius): says whether it found a layer to cut.
static napi_value cut(napi_env env, napi_callback_info info) {
  double radius = 0;
  NSView* view = readArgs(env, info, &radius);
  CALayer* layer = view.layer;
  if (!layer) return answer(env, false);
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  layer.cornerCurve = kCACornerCurveContinuous;
  layer.cornerRadius = radius;
  layer.masksToBounds = radius > 0;
  [CATransaction commit];
  return answer(env, true);
}

// What a see-through window costs is its shadow: the window server works it,
// and the line round the window, out from the window's pixels, again whenever
// anything in the window draws (ops's Mac 12-09, a caret blinking in a cut test
// window: 8–9% of the GPU; told the shape, 1%). `shape` tells macOS the corner
// the cut makes — the window's own radius (`_setCornerRadius:`, drawn in the
// same continuous curve) — and that the shadow follows that shape, as an opaque
// window's does (`_cornerMaskShouldDefineShadow`). Both are private: a macOS
// without either leaves the window as the cut made it. Each window's answer
// rides on it; a window with none gets the system's.
static const void* kShadow = &kShadow;
static IMP systemShadow = NULL;
static Class hooked = Nil;

static BOOL shadowFromShape(id self, SEL cmd) {
  NSNumber* own = objc_getAssociatedObject(self, kShadow);
  if (own) return own.boolValue;
  return systemShadow ? ((BOOL (*)(id, SEL))systemShadow)(self, cmd) : NO;
}

// Answers `_cornerMaskShouldDefineShadow` for the class of Electron's windows,
// once. False when this macOS has no such method, or the window is of another
// class.
static bool hook(NSWindow* window) {
  if (hooked) return [window isKindOfClass:hooked];
  Class cls = [window class];
  SEL sel = NSSelectorFromString(@"_cornerMaskShouldDefineShadow");
  Method system = class_getInstanceMethod(cls, sel);
  if (!system) return false;
  IMP mine = (IMP)shadowFromShape;
  // Its own (a class that answers it) is replaced; otherwise the class gets
  // one, and NSWindow's stays what a window with no answer gets.
  if (class_addMethod(cls, sel, mine, method_getTypeEncoding(system))) {
    systemShadow = method_getImplementation(system);
  } else {
    systemShadow = method_setImplementation(class_getInstanceMethod(cls, sel), mine);
  }
  hooked = cls;
  return true;
}

// Sends a private message that takes nothing, if `target` answers it.
static void tell(id target, NSString* name) {
  SEL sel = NSSelectorFromString(name);
  if ([target respondsToSelector:sel]) ((void (*)(id, SEL))objc_msgSend)(target, sel);
}

// shape(handle, radius): says whether macOS took the corner. 0 gives the window
// the system's corner and shadow back, as `cut` 0 gives it the system's corners:
// a radius below 0 is the system's own. AppKit is told the corner changed, the
// window and its frame both, or a window once shaped, given the system's back,
// keeps drawing its edge and shadow from a 16-point curve rather than the
// system's own picture of it (macOS 26.2, windows off screen: told, the same
// pixels as a window never shaped; at 30 the telling changes none).
static napi_value shape(napi_env env, napi_callback_info info) {
  double radius = 0;
  NSWindow* window = readArgs(env, info, &radius).window;
  SEL set = NSSelectorFromString(@"_setCornerRadius:");
  if (!window || ![window respondsToSelector:set] || !hook(window)) return answer(env, false);
  ((void (*)(id, SEL, CGFloat))objc_msgSend)(window, set, radius > 0 ? (CGFloat)radius : -1);
  objc_setAssociatedObject(window, kShadow, radius > 0 ? @YES : nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  tell(window, @"_cornerMaskChanged");
  tell(window.contentView.superview, @"windowCornerMaskChanged");
  [window invalidateShadow];
  return answer(env, true);
}

NAPI_MODULE_INIT() {
  napi_value fn = NULL;
  if (napi_create_function(env, "cut", NAPI_AUTO_LENGTH, cut, NULL, &fn) == napi_ok) {
    napi_set_named_property(env, exports, "cut", fn);
  }
  if (napi_create_function(env, "shape", NAPI_AUTO_LENGTH, shape, NULL, &fn) == napi_ok) {
    napi_set_named_property(env, exports, "shape", fn);
  }
  return exports;
}
