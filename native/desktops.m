// The desktops agents work on (src/main/computerRuns/desktops.ts, ops 12-29:
// each agent its own, in the row Mission Control shows, the person's left as
// it is). macOS has no call for any of this, so it is done as a person would,
// where nobody looks:
//
// `open(n, name, w, h)` gives the main row's desktop n a screen no monitor
// shows, for as long as windows are moved there: a window can be put on a
// screen, never on a desktop that isn't showing. The screen's first time, its
// desktop is added in Mission Control, which is open for about a second; from
// then on macOS gives a screen of the same number its desktop back. When the
// screen goes (`shut`), its first desktop, always empty, joins the one the
// person is on, and the agent's joins the row, with its windows.
//
// `remove([n…])` takes the desktops out of the row again, as their × does.
//
// `spaces([window…])` and `showing()` say what is where, by macOS's numbers.
//
// A desktop can't be named, so its name is drawn along its top, in letters
// that can be read in Mission Control's small picture of it.

#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <IOKit/IOKitLib.h>
#include <dlfcn.h>
#include <node_api.h>
#include <stdatomic.h>
#include <time.h>
#include <unistd.h>

#define MAX_DESKTOPS 9
static const uint32_t kVendor = 0x4D46;   // "MF"
static const uint32_t kProduct = 0x4144;  // "AD"
static const double kStrip = 120;

@interface NSObject (MafoldVirtualDisplay)
- (instancetype)initWithDescriptor:(id)descriptor;
- (instancetype)initWithWidth:(unsigned int)w height:(unsigned int)h refreshRate:(double)hz;
- (BOOL)applySettings:(id)settings;
- (unsigned int)displayID;
@end

// ── WindowServer's own words for desktops ───────────────────────────────────

static struct {
  int (*connection)(void);
  CFArrayRef (*displays)(int);
  CFArrayRef (*ofWindows)(int, int, CFArrayRef);
  int (*notifyDock)(CFStringRef, int);
} ws;

static bool ready(void) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    void* sl = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_NOW);
    if (!sl) return;
    ws.connection = dlsym(sl, "SLSMainConnectionID");
    ws.displays = dlsym(sl, "SLSCopyManagedDisplaySpaces");
    ws.ofWindows = dlsym(sl, "SLSCopySpacesForWindows");
    ws.notifyDock = dlsym(RTLD_DEFAULT, "CoreDockSendNotification");
  });
  return ws.connection && ws.displays && ws.ofWindows && ws.notifyDock;
}

/** A screen's row: its desktops in order, and the one it shows. */
static NSArray<NSDictionary*>* rows(void) { return CFBridgingRelease(ws.displays(ws.connection())) ?: @[]; }
static NSArray<NSNumber*>* desktopsOf(NSDictionary* row) { return [row[@"Spaces"] valueForKey:@"id64"] ?: @[]; }
static uint64_t shownOn(NSDictionary* row) { return [row[@"Current Space"][@"id64"] unsignedLongLongValue]; }

static NSString* nameOf(CGDirectDisplayID id) {
  CFUUIDRef u = CGDisplayCreateUUIDFromDisplayID(id);
  if (!u) return @"";
  NSString* s = CFBridgingRelease(CFUUIDCreateString(NULL, u));
  CFRelease(u);
  return s;
}

/** Which row is a screen's, -1 for none. */
static NSInteger rowOf(NSArray<NSDictionary*>* all, CGDirectDisplayID id) {
  NSString* name = nameOf(id);
  for (NSUInteger i = 0; i < all.count; i++)
    if ([all[i][@"Display Identifier"] isEqual:name]) return (NSInteger)i;
  return -1;
}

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

// ── Mission Control ─────────────────────────────────────────────────────────

/** Whose windows Mission Control's are: the Dock's until macOS 27. */
static AXUIElementRef missionControl(void) {
  NSOperatingSystemVersion v = NSProcessInfo.processInfo.operatingSystemVersion;
  NSString* owner = v.majorVersion >= 27 ? @"com.apple.WindowManager" : @"com.apple.dock";
  NSRunningApplication* app = [NSRunningApplication runningApplicationsWithBundleIdentifier:owner].firstObject;
  return app ? AXUIElementCreateApplication(app.processIdentifier) : NULL;
}

static id valueOf(id e, CFStringRef what) {
  CFTypeRef v = NULL;
  return AXUIElementCopyAttributeValue((__bridge AXUIElementRef)e, what, &v) == kAXErrorSuccess ? CFBridgingRelease(v) : nil;
}

static void walk(id e, NSString* name, int deep, NSMutableArray* out) {
  if ([valueOf(e, CFSTR("AXIdentifier")) isEqual:name]) {
    [out addObject:e];
    return;
  }
  if (deep >= 8) return;
  for (id k in valueOf(e, kAXChildrenAttribute)) walk(k, name, deep + 1, out);
}

/** Its things of one name, a screen each. */
static NSArray* things(NSString* name) {
  NSMutableArray* out = [NSMutableArray array];
  id mc = CFBridgingRelease(missionControl());
  if (mc) walk(mc, name, 0, out);
  return out;
}

static bool isOpen(void) { return things(@"mc.spaces.list").count > 0; }

/** The one of a screen: by where it is, or by the screen's place among them. */
static id onScreen(NSArray* all, CGDirectDisplayID id_, NSInteger row, bool* byPlace) {
  CGRect screen = CGDisplayBounds(id_);
  id found = nil;
  for (id e in all) {
    id at = valueOf(e, kAXPositionAttribute);
    CGPoint p;
    if (!at || !AXValueGetValue((__bridge AXValueRef)at, kAXValueCGPointType, &p) || !CGRectContainsPoint(screen, p)) continue;
    if (found) {
      found = nil;
      break;
    }
    found = e;
  }
  *byPlace = found != nil;
  return found ?: (row >= 0 && (NSUInteger)row < all.count ? all[(NSUInteger)row] : nil);
}

static bool press(id e, CFStringRef what) { return AXUIElementPerformAction((__bridge AXUIElementRef)e, what) == kAXErrorSuccess; }

static void toggle(void) { ws.notifyDock(CFSTR("com.apple.expose.awake"), 0); }

static void closeMissionControl(void) {
  if (until(1.5, ^bool { return !isOpen(); })) return;
  toggle();
  until(1.5, ^bool { return !isOpen(); });
}

/** Whether a screen shows a desktop other than its first. */
static bool pastFirst(CGDirectDisplayID id_) {
  NSArray* all = rows();
  NSInteger i = rowOf(all, id_);
  if (i < 0) return false;
  NSArray<NSNumber*>* list = desktopsOf(all[(NSUInteger)i]);
  return list.count > 1 && shownOn(all[(NSUInteger)i]) != list.firstObject.unsignedLongLongValue;
}

/** Until the last picture of a row rests, which is the one to press: taken
 *  while it still moves, a press closes Mission Control and goes nowhere. */
static id resting(id list) {
  __block id last = nil;
  __block CGPoint was = {NAN, NAN};
  __block double since = 0;
  until(1.5, ^bool {
    last = [valueOf(list, kAXChildrenAttribute) lastObject];
    id at = last ? valueOf(last, kAXPositionAttribute) : nil;
    CGPoint p;
    if (!at || !AXValueGetValue((__bridge AXValueRef)at, kAXValueCGPointType, &p)) return false;
    if (!CGPointEqualToPoint(p, was)) {
      was = p;
      since = now();
    }
    return now() - since > 0.25;
  });
  return last;
}

/** One time in Mission Control: a desktop added on a screen that has only its
 *  own, and the last one pressed. Nil, or what went wrong. */
static NSString* pressDesktop(CGDirectDisplayID id_, bool* made, bool* byPlace) {
  NSArray* all = rows();
  NSInteger row = rowOf(all, id_);
  NSUInteger was = row >= 0 ? desktopsOf(all[(NSUInteger)row]).count : 0;
  __block id add = nil, list = nil;
  __block bool place = false;
  toggle();
  if (!until(3, ^bool {
        bool a = false, b = false;
        add = onScreen(things(@"mc.spaces.add"), id_, row, &a);
        list = onScreen(things(@"mc.spaces.list"), id_, row, &b);
        place = a && b;
        // One picture for each desktop: else it isn't that screen's list, or not drawn yet.
        return add && list && [valueOf(list, kAXChildrenAttribute) count] == was;
      }))
    return @"Mission Control showed no + for the screen";
  *byPlace = place;
  if (was < 2) {
    if (!press(add, kAXPressAction)) return @"the + took no press";
    if (!until(2.5, ^bool {
          NSArray* r = rows();
          NSInteger i = rowOf(r, id_);
          return i >= 0 && desktopsOf(r[(NSUInteger)i]).count > was && [valueOf(list, kAXChildrenAttribute) count] > was;
        }))
      return @"no desktop was added";
    *made = true;
  }
  id last = resting(list);
  if (!last || !press(last, kAXPressAction)) return @"the new desktop took no press";
  return until(1.5, ^bool { return pastFirst(id_); }) ? nil : @"the screen stayed on its first desktop";
}

/** That screen on its last desktop, one added first if it has only its own.
 *  Nil, or what went wrong. */
static NSString* toDesktop(CGDirectDisplayID id_, bool* made, NSString** how) {
  if (!AXIsProcessTrusted()) return @"Accessibility is off";
  if (isOpen()) return @"Mission Control is open";
  double open = 0;
  bool byPlace = false;
  NSString* wrong = nil;
  int times = 0;
  do {
    double from = now();
    wrong = pressDesktop(id_, made, &byPlace);
    closeMissionControl();
    open += now() - from;
    if (wrong && pastFirst(id_)) wrong = nil;  // it was only late
  } while (++times < 3 && wrong);
  *how = [NSString stringWithFormat:@"%@, Mission Control %d time%@ for %d ms", byPlace ? @"by place" : @"by order", times, times > 1 ? @"s" : @"", (int)(open * 1000)];
  return wrong ? [NSString stringWithFormat:@"%@ (%@)", wrong, *how] : nil;
}

// ── the screens ─────────────────────────────────────────────────────────────

/** What a desktop has here: its screen while windows are moved, and its name. */
static id screens[MAX_DESKTOPS + 1];
static _Atomic uint32_t screenOf[MAX_DESKTOPS + 1];
static NSPanel* strips[MAX_DESKTOPS + 1];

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

/** Every screen where it was, and a new one (0: none) right of them all. macOS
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
  NSString* name = id_ ? nameOf(id_) : @"";
  screenOf[n] = 0;
  @autoreleasepool {
    screens[n] = nil;
  }
  if (!id_) return;
  until(2, ^bool { return !CGDisplayIsOnline(id_); });
  // Its row goes a second or more after it on a slow Mac: only then is its
  // desktop in the person's, and Mission Control as many rows as are listed.
  if (ready()) until(3, ^bool { return ![[rows() valueForKey:@"Display Identifier"] containsObject:name]; });
}

static NSString* giveScreen(uint32_t n, NSString* name, uint32_t w, uint32_t h) {
  Saved s[32];
  CGDirectDisplayID ids[32], main = CGMainDisplayID();
  uint32_t count = 0;
  if (CGGetOnlineDisplayList(32, ids, &count) != kCGErrorSuccess || !count) return @"macOS lists no screens";
  CGPoint at = CGPointZero;
  double right = -INFINITY;
  for (uint32_t i = 0; i < count; i++) {
    s[i] = (Saved){ids[i], CGDisplayMirrorsDisplay(ids[i]), CGDisplayBounds(ids[i]), CGDisplayCopyDisplayMode(ids[i])};
    if (CGRectGetMaxX(s[i].at) > right) {
      right = CGRectGetMaxX(s[i].at);
      at = CGPointMake(right, s[i].at.origin.y);
    }
  }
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
    bool (^good)(void) = ^bool {
      CGRect b = CGDisplayBounds(new);
      return asWas(saved, count, main) && !CGDisplayIsInMirrorSet(new) && CGPointEqualToPoint(b.origin, at) && b.size.width == w && b.size.height == h;
    };
    bool held = false;
    for (int i = 0; i < 4 && !held; i++) {
      if (!good()) lay(s, count, new, at);
      held = until(0.5, good) && (usleep(120000), good());
    }
    if (!held) wrong = @"macOS didn't keep the screen beside the others";
  }
  if (wrong) {
    dropScreen(n);
    if (!asWas(s, count, main)) lay(s, count, 0, at);
  }
  for (uint32_t i = 0; i < count; i++)
    if (s[i].mode) CGDisplayModeRelease(s[i].mode);
  return wrong;
}

// ── the name along the top ──────────────────────────────────────────────────

/** Along the top of the screen the desktop has, or of the main one, whose row
 *  it is in then. Never set to a place on the other: that moves it there. */
static void layStrip(uint32_t n) {
  NSPanel* p = strips[n];
  if (!p) return;
  CGDirectDisplayID id_ = screenOf[n];
  NSScreen* on = nil;
  for (NSScreen* s in NSScreen.screens)
    if ([s.deviceDescription[@"NSScreenNumber"] unsignedIntValue] == id_) on = s;
  if (id_ && !on) return;
  NSRect v = (on ?: NSScreen.screens.firstObject).visibleFrame;
  NSRect to = NSMakeRect(NSMinX(v), NSMaxY(v) - kStrip, NSWidth(v), kStrip);
  if (!NSEqualRects(p.frame, to)) [p setFrame:to display:YES];
  p.contentView.subviews.firstObject.frame = NSMakeRect(0, 14, NSWidth(v), 90);
}

static void drawStrip(uint32_t n, NSString* name) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidChangeScreenParametersNotification
                                                    object:nil
                                                     queue:NSOperationQueue.mainQueue
                                                usingBlock:^(NSNotification* note) {
                                                  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 300 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
                                                    for (uint32_t i = 1; i <= MAX_DESKTOPS; i++) layStrip(i);
                                                  });
                                                }];
  });
  if (strips[n]) return layStrip(n);
  NSPanel* p = [[NSPanel alloc] initWithContentRect:NSZeroRect styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel backing:NSBackingStoreBuffered defer:NO];
  p.releasedWhenClosed = NO;
  p.title = name;
  p.level = NSFloatingWindowLevel;
  p.hidesOnDeactivate = NO;
  p.ignoresMouseEvents = YES;
  p.hasShadow = NO;
  p.backgroundColor = NSColor.controlAccentColor;
  NSTextField* l = [NSTextField labelWithString:name];
  l.font = [NSFont systemFontOfSize:72 weight:NSFontWeightSemibold];
  l.textColor = NSColor.whiteColor;
  l.alignment = NSTextAlignmentCenter;
  [p.contentView addSubview:l];
  strips[n] = p;
  layStrip(n);
  [p orderFrontRegardless];
}

// ── the calls ───────────────────────────────────────────────────────────────

typedef struct {
  napi_async_work work;
  napi_deferred deferred;
  uint32_t n, w, h;
  bool shut, made;
  uint64_t desktop;
  CGRect at;
  char* name;
  char* wrong;
  char* how;
} Job;

static NSString* openNow(Job* j, NSString** how) {
  NSString* name = @(j->name);
  if (!ready()) return @"this macOS says nothing of its desktops";
  if (!screenOf[j->n]) {
    NSString* wrong = giveScreen(j->n, name, j->w, j->h);
    if (wrong) return wrong;
  }
  CGDirectDisplayID id_ = screenOf[j->n];
  __block NSInteger row = -1;
  if (!until(2, ^bool { return (row = rowOf(rows(), id_)) >= 0; })) return @"the screens share their desktops (System Settings ▸ Desktop & Dock ▸ Displays have separate Spaces is off)";
  // Its own desktop comes back a moment after the screen.
  until(0.8, ^bool { return desktopsOf(rows()[(NSUInteger)row]).count > 1; });
  // …and the screen may show it a moment later still. One it was never shown
  // on (an open that went wrong) takes Mission Control again.
  bool has = desktopsOf(rows()[(NSUInteger)row]).count > 1;
  if (!has || !until(0.8, ^bool { return pastFirst(id_); })) {
    NSString* wrong = toDesktop(id_, &j->made, how);
    if (wrong) return wrong;
  }
  // The first is the one that goes with the screen: never that.
  if (!until(2, ^bool {
        NSArray* all = rows();
        NSInteger i = rowOf(all, id_);
        if (i < 0) return false;
        uint64_t shown = shownOn(all[(NSUInteger)i]);
        NSArray<NSNumber*>* list = desktopsOf(all[(NSUInteger)i]);
        if (list.count < 2 || shown == list.firstObject.unsignedLongLongValue) return false;
        j->desktop = shown;
        return true;
      }))
    return @"the screen isn't on the agent's desktop";
  j->at = CGDisplayBounds(id_);
  return nil;
}

static void work(napi_env env, void* data) {
  Job* j = data;
  @autoreleasepool {
    if (j->shut) return dropScreen(j->n);
    NSString* how = nil;
    NSString* wrong = openNow(j, &how);
    if (wrong) dropScreen(j->n);
    j->wrong = wrong ? strdup(wrong.UTF8String) : NULL;
    j->how = how ? strdup(how.UTF8String) : NULL;
  }
}

static void number(napi_env env, napi_value on, const char* name, double v) {
  napi_value x;
  napi_create_double(env, v, &x);
  napi_set_named_property(env, on, name, x);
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
    else {
      // This is the main thread: the only one that may draw.
      @autoreleasepool {
        drawStrip(j->n, @(j->name));
      }
      napi_create_object(env, &out);
      number(env, out, "desktop", (double)j->desktop);
      number(env, out, "x", j->at.origin.x);
      number(env, out, "y", j->at.origin.y);
      number(env, out, "w", j->at.size.width);
      number(env, out, "h", j->at.size.height);
      napi_value how;
      napi_create_string_utf8(env, j->how ? j->how : "its own again", NAPI_AUTO_LENGTH, &how);
      napi_set_named_property(env, out, "how", how);
    }
    napi_resolve_deferred(env, j->deferred, out);
  }
  napi_delete_async_work(env, j->work);
  free(j->name);
  free(j->wrong);
  free(j->how);
  free(j);
}

static napi_value start(napi_env env, Job* j) {
  napi_value name, promise;
  napi_create_promise(env, &j->deferred, &promise);
  napi_create_string_utf8(env, "mafold-desktop", NAPI_AUTO_LENGTH, &name);
  napi_create_async_work(env, NULL, name, work, done, j, &j->work);
  napi_queue_async_work(env, j->work);
  return promise;
}

static bool numberOf(napi_env env, napi_value v, uint32_t* n) { return napi_get_value_uint32(env, v, n) == napi_ok && *n >= 1 && *n <= MAX_DESKTOPS; }

// open(n, name, w, h): { desktop, x, y, w, h, how }. One call of these at a time.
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

// shut(n): its screen goes, and the desktop joins the person's row.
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

/** Their × in Mission Control: how many went, and what was seen of it. */
static uint32_t removeNow(NSSet<NSNumber*>* which, NSString** how) {
  uint32_t gone = 0;
  double from = now();
  if (!ready() || !AXIsProcessTrusted()) *how = @"Accessibility is off";
  else if (isOpen()) *how = @"Mission Control is open";
  else {
    toggle();
    NSArray* before = rows();
    bool up = until(3, ^bool { return things(@"mc.spaces.list").count >= before.count; });
    double opened = now() - from;
    for (NSUInteger r = 0; up && r < before.count; r++) {
      CFUUIDRef u = CFUUIDCreateFromString(NULL, (__bridge CFStringRef)(before[r][@"Display Identifier"]));
      CGDirectDisplayID id_ = u ? CGDisplayGetDisplayIDFromUUID(u) : 0;
      if (u) CFRelease(u);
      NSArray<NSNumber*>* all = desktopsOf(before[r]);
      // From the last on: the places before it stay.
      for (NSInteger i = (NSInteger)all.count - 1; i >= 0; i--) {
        if (![which containsObject:all[(NSUInteger)i]]) continue;
        bool place;
        NSArray* kids = valueOf(onScreen(things(@"mc.spaces.list"), id_, (NSInteger)r, &place), kAXChildrenAttribute);
        if ((NSUInteger)i >= kids.count || !press(kids[(NSUInteger)i], CFSTR("AXRemoveDesktop"))) continue;
        if (until(1.5, ^bool { return ![desktopsOf(rows()[r]) containsObject:all[(NSUInteger)i]]; })) gone++;
      }
    }
    if (isOpen()) toggle();
    *how = [NSString stringWithFormat:@"%@ after %d ms, %d ms in all", up ? @"Mission Control" : @"no Mission Control", (int)(opened * 1000), (int)((now() - from) * 1000)];
  }
  return gone;
}

// remove([desktop…]), by macOS's numbers: { gone, how }. The app is quitting,
// so it answers when it is done.
static napi_value remove_(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1], out, v;
  uint32_t count = 0, gone = 0;
  NSString* how = nil;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc != 1 || napi_get_array_length(env, argv[0], &count) != napi_ok) {
    napi_throw_type_error(env, NULL, "remove([desktop…])");
    return NULL;
  }
  @autoreleasepool {
    NSMutableSet<NSNumber*>* which = [NSMutableSet set];
    for (uint32_t i = 0; i < count; i++) {
      double d = 0;
      if (napi_get_element(env, argv[0], i, &v) == napi_ok && napi_get_value_double(env, v, &d) == napi_ok) [which addObject:@((uint64_t)d)];
    }
    for (uint32_t n = 1; n <= MAX_DESKTOPS; n++) {
      if (screenOf[n]) dropScreen(n);
      [strips[n] close];
      strips[n] = nil;
    }
    if (which.count) gone = removeNow(which, &how);
  }
  napi_create_object(env, &out);
  napi_create_uint32(env, gone, &v);
  napi_set_named_property(env, out, "gone", v);
  napi_create_string_utf8(env, how.UTF8String ?: "", NAPI_AUTO_LENGTH, &v);
  napi_set_named_property(env, out, "how", v);
  return out;
}

static napi_value listOf(napi_env env, NSArray<NSNumber*>* all) {
  napi_value out, v;
  napi_create_array(env, &out);
  uint32_t i = 0;
  for (NSNumber* n in all) {
    napi_create_double(env, n.doubleValue, &v);
    napi_set_element(env, out, i++, v);
  }
  return out;
}

// spaces([window…]): for each, the desktops it is on.
static napi_value spaces(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1], out, v;
  uint32_t count = 0, window = 0;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc != 1 || napi_get_array_length(env, argv[0], &count) != napi_ok) {
    napi_throw_type_error(env, NULL, "spaces([window…])");
    return NULL;
  }
  napi_create_array(env, &out);
  @autoreleasepool {
    for (uint32_t i = 0; i < count; i++) {
      NSArray* on = napi_get_element(env, argv[0], i, &v) == napi_ok && napi_get_value_uint32(env, v, &window) == napi_ok && ready() ? CFBridgingRelease(ws.ofWindows(ws.connection(), 7, (__bridge CFArrayRef) @[ @(window) ])) : nil;
      napi_set_element(env, out, i, listOf(env, on ?: @[]));
    }
  }
  return out;
}

// showing(): the desktop each screen is on, the main one's first.
static napi_value showing(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    NSMutableArray* out = [NSMutableArray array];
    if (ready()) {
      NSArray* all = rows();
      NSInteger main = rowOf(all, CGMainDisplayID());
      for (NSUInteger i = 0; i < all.count; i++) [out insertObject:@(shownOn(all[i])) atIndex:(NSInteger)i == main ? 0 : out.count];
    }
    return listOf(env, out);
  }
}

// idle(): how long the person has touched nothing, in ms.
static napi_value idle(napi_env env, napi_callback_info info) {
  napi_value out;
  double ms = 0;
  io_service_t hid = IOServiceGetMatchingService(MACH_PORT_NULL, IOServiceMatching("IOHIDSystem"));
  if (hid) {
    NSNumber* ns = CFBridgingRelease(IORegistryEntryCreateCFProperty(hid, CFSTR("HIDIdleTime"), kCFAllocatorDefault, 0));
    ms = ns.doubleValue / 1e6;
    IOObjectRelease(hid);
  }
  napi_create_double(env, ms, &out);
  return out;
}

NAPI_MODULE_INIT() {
  struct {
    const char* name;
    napi_callback fn;
  } all[] = {{"open", open_}, {"shut", shut}, {"remove", remove_}, {"spaces", spaces}, {"showing", showing}, {"idle", idle}};
  for (size_t i = 0; i < sizeof(all) / sizeof(*all); i++) {
    napi_value fn;
    napi_create_function(env, all[i].name, NAPI_AUTO_LENGTH, all[i].fn, NULL, &fn);
    napi_set_named_property(env, exports, all[i].name, fn);
  }
  return exports;
}
