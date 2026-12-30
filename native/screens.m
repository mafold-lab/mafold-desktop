// The screens agents work on (src/main/computerRuns/hidden.ts, ops 12-30: all
// of it where the person sees and feels nothing). One that no monitor shows,
// for each agent at work, by CoreGraphics' own virtual display: made with
// `open(n, name, w, h)`, gone with `shut(n)`, and `at(n)` says where it is now,
// as macOS moves the others when one goes. Nothing is added to the row of
// desktops in Mission Control, and it is never opened.
//
// It touches the person's screens at one corner only, so that the pointer
// doesn't slide off an edge into it.
//
// `keyed()`: how long ago the person pressed or let go of ⌘ or another such
// key, in ms: an app that came to the front just after is one they went to.

#import <AppKit/AppKit.h>
#include <node_api.h>
#include <stdatomic.h>
#include <time.h>
#include <unistd.h>

#define MAX_SCREENS 3
static const uint32_t kVendor = 0x4D46;   // "MF"
// Not the 0x4144 of the desktops of 0.1.56 and 0.1.57: macOS gives a screen it
// knows its desktops back.
static const uint32_t kProduct = 0x4148;

@interface NSObject (MafoldVirtualDisplay)
- (instancetype)initWithDescriptor:(id)descriptor;
- (instancetype)initWithWidth:(unsigned int)w height:(unsigned int)h refreshRate:(double)hz;
- (BOOL)applySettings:(id)settings;
- (unsigned int)displayID;
@end

static double now(void) { return (double)clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1e9; }

/** Until `done` or for `s` seconds at most; whether it was. */
static bool until(double s, bool (^done)(void)) {
  double end = now() + s;
  while (!done()) {
    if (now() > end) return false;
    usleep(10000);
  }
  return true;
}

/** By number, 1 to MAX_SCREENS. */
static id screens[MAX_SCREENS + 1];
static _Atomic uint32_t screenOf[MAX_SCREENS + 1];

typedef struct {
  CGDirectDisplayID id, mirrors;
  CGRect at;
  CGDisplayModeRef mode;
} Saved;

static bool sameMode(CGDisplayModeRef a, CGDisplayModeRef b) {
  return !a || (b && CGDisplayModeGetWidth(a) == CGDisplayModeGetWidth(b) && CGDisplayModeGetHeight(a) == CGDisplayModeGetHeight(b) &&
                CGDisplayModeGetPixelWidth(a) == CGDisplayModeGetPixelWidth(b) && CGDisplayModeGetPixelHeight(a) == CGDisplayModeGetPixelHeight(b));
}

/** Whether the person's screens are as they were. */
static bool asWas(const Saved* s, uint32_t n, CGDirectDisplayID main) {
  if (CGMainDisplayID() != main) return false;
  for (uint32_t i = 0; i < n; i++) {
    if (CGDisplayMirrorsDisplay(s[i].id) != s[i].mirrors) return false;
    if (s[i].mirrors) continue;
    CGDisplayModeRef m = CGDisplayCopyDisplayMode(s[i].id);
    bool same = CGRectEqualToRect(CGDisplayBounds(s[i].id), s[i].at) && sameMode(s[i].mode, m);
    if (m) CGDisplayModeRelease(m);
    if (!same) return false;
  }
  return true;
}

/** Every screen where it was, and a new one (0: none) at its place. macOS
 *  may mirror a new screen, or move the others for it. For this session only. */
static bool lay(const Saved* s, uint32_t n, CGDirectDisplayID new, CGPoint at) {
  CGDisplayConfigRef c;
  if (CGBeginDisplayConfiguration(&c) != kCGErrorSuccess) return false;
  if (new) {
    if (CGDisplayIsInMirrorSet(new)) CGConfigureDisplayMirrorOfDisplay(c, new, kCGNullDirectDisplay);
    CGConfigureDisplayOrigin(c, new, (int32_t)at.x, (int32_t)at.y);
  }
  for (uint32_t i = 0; i < n; i++) {
    if (CGDisplayMirrorsDisplay(s[i].id) != s[i].mirrors) CGConfigureDisplayMirrorOfDisplay(c, s[i].id, s[i].mirrors);
    if (s[i].mirrors) continue;
    CGDisplayModeRef m = CGDisplayCopyDisplayMode(s[i].id);
    if (s[i].mode && !sameMode(s[i].mode, m)) CGConfigureDisplayWithDisplayMode(c, s[i].id, s[i].mode, NULL);
    if (m) CGDisplayModeRelease(m);
    CGPoint is = CGDisplayBounds(s[i].id).origin;
    if (!CGPointEqualToPoint(is, s[i].at.origin)) CGConfigureDisplayOrigin(c, s[i].id, (int32_t)s[i].at.origin.x, (int32_t)s[i].at.origin.y);
  }
  return CGCompleteDisplayConfiguration(c, kCGConfigureForSession) == kCGErrorSuccess;
}

static id makeScreen(uint32_t n, NSString* name, uint32_t w, uint32_t h) {
  Class D = NSClassFromString(@"CGVirtualDisplayDescriptor"), S = NSClassFromString(@"CGVirtualDisplaySettings"), M = NSClassFromString(@"CGVirtualDisplayMode"), V = NSClassFromString(@"CGVirtualDisplay");
  if (!D || !S || !M || !V) return nil;
  @try {
    NSObject* d = [D new];
    [d setValue:name forKey:@"name"];
    [d setValue:@(w) forKey:@"maxPixelsWide"];
    [d setValue:@(h) forKey:@"maxPixelsHigh"];
    [d setValue:[NSValue valueWithSize:NSMakeSize(25.4 * w / 110, 25.4 * h / 110)] forKey:@"sizeInMillimeters"];
    [d setValue:@(kVendor) forKey:@"vendorID"];
    [d setValue:@(kProduct) forKey:@"productID"];
    [d setValue:@(n) forKey:@"serialNum"];
    [d setValue:dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0) forKey:@"queue"];
    id v = [[V alloc] initWithDescriptor:d];
    NSObject* s = [S new];
    [s setValue:@0 forKey:@"hiDPI"];
    [s setValue:@[ [[M alloc] initWithWidth:w height:h refreshRate:60] ] forKey:@"modes"];
    return v && [v applySettings:s] && [v displayID] ? v : nil;
  } @catch (NSException* e) {
    return nil;  // a macOS where these are called otherwise
  }
}

static void dropScreen(uint32_t n) {
  CGDirectDisplayID id_ = screenOf[n];
  screenOf[n] = 0;
  @autoreleasepool {
    screens[n] = nil;
  }
  if (id_) until(2, ^bool { return !CGDisplayIsOnline(id_); });
}

/** The corner of the person's screens each one is at, so that none moves when
 *  another goes. The Dock goes to the outermost screen on its side: that has to
 *  stay theirs. */
static CGPoint cornerFor(uint32_t n, CGRect leftmost, CGRect rightmost, double w, double h) {
  NSString* dock = CFBridgingRelease(CFPreferencesCopyAppValue(CFSTR("orientation"), CFSTR("com.apple.dock")));
  bool onRight = [@"right" isEqual:dock], side = onRight || [@"left" isEqual:dock];
  bool left = onRight || (n == 3 && !side);
  CGRect e = left ? leftmost : rightmost;
  double x = left ? CGRectGetMinX(e) - w : CGRectGetMaxX(e);
  if (n == 2) return CGPointMake(x, CGRectGetMinY(e) - h);
  return CGPointMake(x, CGRectGetMaxY(e) + (n == 3 && side ? h : 0));
}

static bool isOurs(CGDirectDisplayID id_) {
  for (uint32_t n = 1; n <= MAX_SCREENS; n++)
    if (screenOf[n] == id_) return true;
  return false;
}

static NSString* giveScreen(uint32_t n, NSString* name, uint32_t w, uint32_t h) {
  Saved s[32];
  CGDirectDisplayID ids[32], main = CGMainDisplayID();
  uint32_t count = 0;
  if (CGGetOnlineDisplayList(32, ids, &count) != kCGErrorSuccess || !count) return @"macOS lists no screens";
  CGRect leftmost = CGRectNull, rightmost = CGRectNull, all = CGRectNull;
  for (uint32_t i = 0; i < count; i++) {
    s[i] = (Saved){ids[i], CGDisplayMirrorsDisplay(ids[i]), CGDisplayBounds(ids[i]), CGDisplayCopyDisplayMode(ids[i])};
    all = CGRectUnion(all, s[i].at);
    if (isOurs(ids[i])) continue;
    if (CGRectIsNull(leftmost) || CGRectGetMinX(s[i].at) < CGRectGetMinX(leftmost)) leftmost = s[i].at;
    if (CGRectIsNull(rightmost) || CGRectGetMaxX(s[i].at) > CGRectGetMaxX(rightmost)) rightmost = s[i].at;
  }
  // Corner to corner; side by side on a macOS that won't have that.
  CGPoint spots[] = {cornerFor(n, leftmost, rightmost, w, h), CGPointMake(CGRectGetMaxX(all), CGRectGetMinY(rightmost))};
  NSString* wrong = nil;
  @autoreleasepool {
    screens[n] = makeScreen(n, name, w, h);
  }
  CGDirectDisplayID new = screens[n] ? [screens[n] displayID] : 0;
  screenOf[n] = new;
  if (!new) wrong = @"macOS makes no screen";
  else if (!until(2, ^bool { return CGDisplayIsOnline(new) && CGDisplayBounds(new).size.width > 0; })) wrong = @"the screen didn't come";
  else {
    // macOS arranges the screens itself a moment after one comes: until it holds.
    const Saved* saved = s;
    __block CGPoint at;
    bool (^good)(void) = ^bool {
      CGRect b = CGDisplayBounds(new);
      return asWas(saved, count, main) && !CGDisplayIsInMirrorSet(new) && CGPointEqualToPoint(b.origin, at) && b.size.width == w && b.size.height == h;
    };
    bool held = false;
    for (int i = 0; i < 8 && !held; i++) {
      at = spots[i / 4];
      if (!good()) lay(s, count, new, at);
      held = until(0.5, good) && (usleep(120000), good());
    }
    if (!held) wrong = @"macOS didn't keep the screen where it was put";
  }
  if (wrong) {
    dropScreen(n);
    if (!asWas(s, count, main)) lay(s, count, 0, CGPointZero);
  }
  for (uint32_t i = 0; i < count; i++)
    if (s[i].mode) CGDisplayModeRelease(s[i].mode);
  return wrong;
}

// ── the calls ───────────────────────────────────────────────────────────────

typedef struct {
  napi_async_work work;
  napi_deferred deferred;
  uint32_t n, w, h;
  bool shut;
  char* name;
  char* wrong;
} Job;

static void work(napi_env env, void* data) {
  Job* j = data;
  @autoreleasepool {
    if (j->shut) return dropScreen(j->n);
    NSString* wrong = screenOf[j->n] ? nil : giveScreen(j->n, @(j->name), j->w, j->h);
    j->wrong = wrong ? strdup(wrong.UTF8String) : NULL;
  }
}

/** Where a screen is, and macOS's number for it; null for none. */
static napi_value placeOf(napi_env env, uint32_t n) {
  napi_value out, v;
  CGDirectDisplayID id_ = screenOf[n];
  if (!id_ || !CGDisplayIsOnline(id_)) {
    napi_get_null(env, &out);
    return out;
  }
  CGRect b = CGDisplayBounds(id_);
  struct {
    const char* name;
    double v;
  } all[] = {{"id", id_}, {"x", b.origin.x}, {"y", b.origin.y}, {"w", b.size.width}, {"h", b.size.height}};
  napi_create_object(env, &out);
  for (size_t i = 0; i < sizeof(all) / sizeof(*all); i++) {
    napi_create_double(env, all[i].v, &v);
    napi_set_named_property(env, out, all[i].name, v);
  }
  return out;
}

static void done(napi_env env, napi_status status, void* data) {
  Job* j = data;
  napi_value out;
  if (j->wrong) {
    napi_value text;
    napi_create_string_utf8(env, j->wrong, NAPI_AUTO_LENGTH, &text);
    napi_create_error(env, NULL, text, &out);
    napi_reject_deferred(env, j->deferred, out);
  } else {
    if (j->shut) napi_get_undefined(env, &out);
    else out = placeOf(env, j->n);
    napi_resolve_deferred(env, j->deferred, out);
  }
  napi_delete_async_work(env, j->work);
  free(j->name);
  free(j->wrong);
  free(j);
}

static napi_value start(napi_env env, Job* j) {
  napi_value name, promise;
  napi_create_promise(env, &j->deferred, &promise);
  napi_create_string_utf8(env, "mafold-screen", NAPI_AUTO_LENGTH, &name);
  napi_create_async_work(env, NULL, name, work, done, j, &j->work);
  napi_queue_async_work(env, j->work);
  return promise;
}

static bool numberOf(napi_env env, napi_value v, uint32_t* n) { return napi_get_value_uint32(env, v, n) == napi_ok && *n >= 1 && *n <= MAX_SCREENS; }

// open(n, name, w, h): { id, x, y, w, h }. One open or shut at a time.
static napi_value open_(napi_env env, napi_callback_info info) {
  size_t argc = 4, length = 0;
  napi_value argv[4];
  Job* j = calloc(1, sizeof(Job));
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc != 4 || !numberOf(env, argv[0], &j->n) || napi_get_value_string_utf8(env, argv[1], NULL, 0, &length) != napi_ok || !length ||
      napi_get_value_uint32(env, argv[2], &j->w) != napi_ok || napi_get_value_uint32(env, argv[3], &j->h) != napi_ok || j->w < 640 || j->h < 480 || j->w > 7680 || j->h > 7680) {
    free(j);
    napi_throw_type_error(env, NULL, "open(n, name, w, h)");
    return NULL;
  }
  j->name = malloc(length + 1);
  napi_get_value_string_utf8(env, argv[1], j->name, length + 1, NULL);
  return start(env, j);
}

// shut(n): it goes. macOS puts a window still on it on the person's.
static napi_value shut(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  Job* j = calloc(1, sizeof(Job));
  j->shut = true;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc != 1 || !numberOf(env, argv[0], &j->n)) {
    free(j);
    napi_throw_type_error(env, NULL, "shut(n)");
    return NULL;
  }
  return start(env, j);
}

// at(n): { id, x, y, w, h }, or null.
static napi_value at(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  uint32_t n = 0;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc != 1 || !numberOf(env, argv[0], &n)) {
    napi_throw_type_error(env, NULL, "at(n)");
    return NULL;
  }
  return placeOf(env, n);
}

// keyed(): ms since the person's last press of a modifier key, by the keyboard's own count.
static napi_value keyed(napi_env env, napi_callback_info info) {
  napi_value out;
  napi_create_double(env, CGEventSourceSecondsSinceLastEventType(kCGEventSourceStateHIDSystemState, kCGEventFlagsChanged) * 1000, &out);
  return out;
}

NAPI_MODULE_INIT() {
  struct {
    const char* name;
    napi_callback fn;
  } all[] = {{"open", open_}, {"shut", shut}, {"at", at}, {"keyed", keyed}};
  for (size_t i = 0; i < sizeof(all) / sizeof(*all); i++) {
    napi_value fn;
    napi_create_function(env, all[i].name, NAPI_AUTO_LENGTH, all[i].fn, NULL, &fn);
    napi_set_named_property(env, exports, all[i].name, fn);
  }
  return exports;
}
