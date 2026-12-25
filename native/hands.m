// What a computer run needs of macOS that Electron doesn't have
// (src/main/computerRuns/hands.ts, ops 12-24):
//
// `watch(cb)` says when the person's own hands are on another app: which
// process they pressed, scrolled or typed in, and nothing of what they typed
// but whether it was Escape. The driver's own presses carry its mark, and are
// not said. macOS gives a program these events only where the person turned on
// Accessibility for it, and never those of a password field.
//
// `read(jpeg, x, y)` reads the words at a point of a window's picture, on this
// computer: an app that draws its own window names none of its buttons.
//
// `picture(window, side)` is a window's picture where the driver has none: on
// another desktop it is given only the part inside the screen's edges, finds
// that isn't the window's size, and drops it (Cua Driver 0.85.0, ops 12-25).

#import <AppKit/AppKit.h>
#import <ImageIO/ImageIO.h>
#import <Vision/Vision.h>
#include <dlfcn.h>
#include <node_api.h>
#include <stdlib.h>

// Cua Driver's `AGENT_EVENT_SOURCE_USER_DATA`: "CUA_AGNT", big-endian.
static const int64_t kDriverMark = 0x4355415F41474E54LL;
static const unsigned short kEscape = 53;

typedef struct {
  int kind;  // 0 press, 1 scroll, 2 key
  int pid;
  bool esc;
} Hand;

static id monitor = nil;
static napi_threadsafe_function hear = NULL;

/** Whose window is at a point of the screen. */
static pid_t ownerAt(NSPoint p) {
  NSInteger number = [NSWindow windowNumberAtPoint:p belowWindowWithWindowNumber:0];
  if (number <= 0) return 0;
  CFArrayRef list = CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, (CGWindowID)number);
  NSArray* info = CFBridgingRelease(list);
  NSNumber* pid = info.firstObject[(__bridge NSString*)kCGWindowOwnerPID];
  return pid.intValue;
}

static void onEvent(NSEvent* e) {
  if (!hear) return;
  CGEventRef cg = e.CGEvent;
  if (cg && CGEventGetIntegerValueField(cg, kCGEventSourceUserData) == kDriverMark) return;
  Hand* h = calloc(1, sizeof(Hand));
  if (!h) return;
  if (e.type == NSEventTypeKeyDown) {
    if (e.isARepeat) {
      free(h);
      return;
    }
    h->kind = 2;
    h->esc = e.keyCode == kEscape;
    h->pid = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
  } else {
    h->kind = e.type == NSEventTypeScrollWheel ? 1 : 0;
    // An event of another app's has no window here: its place is the screen's.
    h->pid = ownerAt(e.locationInWindow);
  }
  if (h->pid <= 0 || napi_call_threadsafe_function(hear, h, napi_tsfn_nonblocking) != napi_ok) free(h);
}

static void tell(napi_env env, napi_value cb, void* context, void* data) {
  Hand* h = data;
  if (env && cb) {
    static const char* const kinds[] = {"press", "scroll", "key"};
    napi_value self, args[3];
    napi_get_undefined(env, &self);
    napi_create_string_utf8(env, kinds[h->kind], NAPI_AUTO_LENGTH, &args[0]);
    napi_create_int32(env, h->pid, &args[1]);
    napi_get_boolean(env, h->esc, &args[2]);
    napi_call_function(env, self, cb, 3, args, NULL);
  }
  free(h);
}

static void unwatch(void) {
  if (monitor) [NSEvent removeMonitor:monitor];
  monitor = nil;
  if (hear) napi_release_threadsafe_function(hear, napi_tsfn_abort);
  hear = NULL;
}

// watch(cb | null): one listener, the last one given. Says whether it listens.
static napi_value watch(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1], name, result;
  napi_valuetype type = napi_undefined;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc == 1) napi_typeof(env, argv[0], &type);
  unwatch();
  if (type == napi_function) {
    napi_create_string_utf8(env, "mafold-hands", NAPI_AUTO_LENGTH, &name);
    if (napi_create_threadsafe_function(env, argv[0], NULL, name, 64, 1, NULL, NULL, NULL, tell, &hear) == napi_ok) {
      napi_unref_threadsafe_function(env, hear);
      monitor = [NSEvent addGlobalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown | NSEventMaskRightMouseDown | NSEventMaskOtherMouseDown | NSEventMaskScrollWheel | NSEventMaskKeyDown
                                                       handler:^(NSEvent* e) {
                                                         onEvent(e);
                                                       }];
      if (!monitor) unwatch();
    }
  }
  napi_get_boolean(env, monitor != nil, &result);
  return result;
}

typedef struct {
  napi_async_work work;
  napi_deferred deferred;
  void* jpeg;
  size_t length;
  double x, y;
  char* words;
} Reading;

/** The words whose box the point is in, a little room around each. */
static NSString* wordsAt(NSData* jpeg, double x, double y) {
  CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)jpeg, NULL);
  if (!source) return nil;
  CGImageRef whole = CGImageSourceCreateImageAtIndex(source, 0, NULL);
  CFRelease(source);
  if (!whole) return nil;
  CGRect room = CGRectIntersection(CGRectMake(x - 300, y - 90, 600, 180), CGRectMake(0, 0, CGImageGetWidth(whole), CGImageGetHeight(whole)));
  CGImageRef part = CGRectIsEmpty(room) ? NULL : CGImageCreateWithImageInRect(whole, CGRectIntegral(room));
  CGImageRelease(whole);
  if (!part) return nil;
  double w = CGImageGetWidth(part), h = CGImageGetHeight(part);
  VNRecognizeTextRequest* ask = [VNRecognizeTextRequest new];
  ask.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
  ask.usesLanguageCorrection = NO;
  NSArray* known = [ask supportedRecognitionLanguagesAndReturnError:nil] ?: @[];
  NSMutableArray* langs = [NSMutableArray array];
  for (NSString* l in @[ @"zh-Hans", @"zh-Hant", @"en-US", @"ja-JP", @"ko-KR" ])
    if ([known containsObject:l]) [langs addObject:l];
  if (langs.count) ask.recognitionLanguages = langs;
  VNImageRequestHandler* on = [[VNImageRequestHandler alloc] initWithCGImage:part options:@{}];
  BOOL read = [on performRequests:@[ ask ] error:nil];
  CGImageRelease(part);
  if (!read) return nil;
  // Vision measures from the bottom left, in parts of the picture.
  CGPoint at = CGPointMake(x - CGRectGetMinX(CGRectIntegral(room)), h - (y - CGRectGetMinY(CGRectIntegral(room))));
  NSMutableArray* found = [NSMutableArray array];
  for (VNRecognizedTextObservation* o in ask.results) {
    CGRect b = CGRectMake(o.boundingBox.origin.x * w, o.boundingBox.origin.y * h, o.boundingBox.size.width * w, o.boundingBox.size.height * h);
    NSString* s = [o topCandidates:1].firstObject.string;
    if (s.length && CGRectContainsPoint(CGRectInset(b, -14, -10), at)) [found addObject:s];
  }
  return [found componentsJoinedByString:@" "];
}

static void readNow(napi_env env, void* data) {
  Reading* r = data;
  @autoreleasepool {
    NSString* s = wordsAt([NSData dataWithBytesNoCopy:r->jpeg length:r->length freeWhenDone:NO], r->x, r->y);
    r->words = s ? strdup(s.UTF8String) : NULL;
  }
}

static void readDone(napi_env env, napi_status status, void* data) {
  Reading* r = data;
  napi_value words;
  if (status == napi_ok && r->words) napi_create_string_utf8(env, r->words, NAPI_AUTO_LENGTH, &words);
  else napi_get_null(env, &words);
  napi_resolve_deferred(env, r->deferred, words);
  napi_delete_async_work(env, r->work);
  free(r->jpeg);
  free(r->words);
  free(r);
}

// read(jpeg, x, y): the words there, "" for none, null for a picture it can't read.
static napi_value readAt(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3], name, promise;
  void* data = NULL;
  size_t length = 0;
  double x = 0, y = 0;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc != 3 || napi_get_buffer_info(env, argv[0], &data, &length) != napi_ok ||
      napi_get_value_double(env, argv[1], &x) != napi_ok || napi_get_value_double(env, argv[2], &y) != napi_ok) {
    napi_throw_type_error(env, NULL, "read(jpeg, x, y)");
    return NULL;
  }
  Reading* r = calloc(1, sizeof(Reading));
  r->jpeg = malloc(length ? length : 1);
  memcpy(r->jpeg, data, length);
  r->length = length;
  r->x = x;
  r->y = y;
  napi_create_promise(env, &r->deferred, &promise);
  napi_create_string_utf8(env, "mafold-read", NAPI_AUTO_LENGTH, &name);
  napi_create_async_work(env, NULL, name, readNow, readDone, r, &r->work);
  napi_queue_async_work(env, r->work);
  return promise;
}

typedef struct {
  napi_async_work work;
  napi_deferred deferred;
  uint32_t window;
  uint32_t side;
  void* jpeg;
  size_t length;
  size_t w, h;
} Taking;

/** The whole window, on whatever desktop it is: ScreenCaptureKit refuses one
 *  that isn't on this desktop, and this older call doesn't. The newest SDKs no
 *  longer declare it, so it is asked for by name; NULL where macOS dropped it. */
static CGImageRef wholeWindow(CGWindowID window) {
  typedef CGImageRef (*Take)(CGRect, CGWindowListOption, CGWindowID, uint32_t);
  static Take take;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    take = (Take)dlsym(RTLD_DEFAULT, "CGWindowListCreateImage");
  });
  // Without its shadow, at the screen's own resolution.
  return take ? take(CGRectNull, kCGWindowListOptionIncludingWindow, window, (1 << 0) | (1 << 3)) : NULL;
}

/** Whether a picture is the window's own shape, and not a part of it. */
static bool isWhole(CGImageRef image, CGWindowID window) {
  NSArray* info = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, window));
  CGRect box = CGRectZero;
  NSDictionary* bounds = info.firstObject[(__bridge NSString*)kCGWindowBounds];
  if (!bounds || !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)bounds, &box) || box.size.width <= 0 || box.size.height <= 0) return false;
  return fabs(CGImageGetWidth(image) / box.size.width - CGImageGetHeight(image) / box.size.height) <= 0.03;
}

static void takeNow(napi_env env, void* data) {
  Taking* t = data;
  @autoreleasepool {
    CGImageRef whole = wholeWindow(t->window);
    if (!whole) return;
    double w = CGImageGetWidth(whole), h = CGImageGetHeight(whole);
    // As the driver sizes its own: a point of one is the same point of the other.
    double by = fmin(1, t->side / fmax(w, h));
    t->w = (size_t)fmax(1, round(w * by));
    t->h = (size_t)fmax(1, round(h * by));
    CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef on = isWhole(whole, t->window) ? CGBitmapContextCreate(NULL, t->w, t->h, 8, t->w * 4, rgb, (uint32_t)kCGImageAlphaPremultipliedLast) : NULL;
    CGColorSpaceRelease(rgb);
    if (on) {
      CGContextSetInterpolationQuality(on, kCGInterpolationHigh);
      CGContextDrawImage(on, CGRectMake(0, 0, t->w, t->h), whole);
      // Nothing drawn at all: macOS had no picture of it.
      const uint8_t* px = CGBitmapContextGetData(on);
      bool any = false;
      for (size_t i = 3; !any && i < t->w * t->h * 4; i += 4) any = px[i] != 0;
      CGImageRef small = any ? CGBitmapContextCreateImage(on) : NULL;
      if (small) {
        NSMutableData* jpeg = [NSMutableData data];
        CGImageDestinationRef to = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)jpeg, CFSTR("public.jpeg"), 1, NULL);
        if (to) {
          CGImageDestinationAddImage(to, small, (__bridge CFDictionaryRef) @{(__bridge NSString*)kCGImageDestinationLossyCompressionQuality : @0.85});
          if (CGImageDestinationFinalize(to) && (t->jpeg = malloc(jpeg.length))) {
            memcpy(t->jpeg, jpeg.bytes, jpeg.length);
            t->length = jpeg.length;
          }
          CFRelease(to);
        }
        CGImageRelease(small);
      }
      CGContextRelease(on);
    }
    CGImageRelease(whole);
  }
}

static void takeDone(napi_env env, napi_status status, void* data) {
  Taking* t = data;
  napi_value out, v;
  if (status == napi_ok && t->jpeg && napi_create_buffer_copy(env, t->length, t->jpeg, NULL, &v) == napi_ok) {
    napi_create_object(env, &out);
    napi_set_named_property(env, out, "jpeg", v);
    napi_create_uint32(env, (uint32_t)t->w, &v);
    napi_set_named_property(env, out, "w", v);
    napi_create_uint32(env, (uint32_t)t->h, &v);
    napi_set_named_property(env, out, "h", v);
  } else {
    napi_get_null(env, &out);
  }
  napi_resolve_deferred(env, t->deferred, out);
  napi_delete_async_work(env, t->work);
  free(t->jpeg);
  free(t);
}

// picture(window, side): { jpeg, w, h }, its longer side `side` at most, or null.
static napi_value picture(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2], name, promise;
  uint32_t window = 0, side = 0;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc != 2 || napi_get_value_uint32(env, argv[0], &window) != napi_ok || napi_get_value_uint32(env, argv[1], &side) != napi_ok || !window || !side) {
    napi_throw_type_error(env, NULL, "picture(window, side)");
    return NULL;
  }
  Taking* t = calloc(1, sizeof(Taking));
  t->window = window;
  t->side = side;
  napi_create_promise(env, &t->deferred, &promise);
  napi_create_string_utf8(env, "mafold-picture", NAPI_AUTO_LENGTH, &name);
  napi_create_async_work(env, NULL, name, takeNow, takeDone, t, &t->work);
  napi_queue_async_work(env, t->work);
  return promise;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "watch", NAPI_AUTO_LENGTH, watch, NULL, &fn);
  napi_set_named_property(env, exports, "watch", fn);
  napi_create_function(env, "read", NAPI_AUTO_LENGTH, readAt, NULL, &fn);
  napi_set_named_property(env, exports, "read", fn);
  napi_create_function(env, "picture", NAPI_AUTO_LENGTH, picture, NULL, &fn);
  napi_set_named_property(env, exports, "picture", fn);
  return exports;
}
