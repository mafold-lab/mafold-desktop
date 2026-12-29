// The Mac side of check-desktop-change.mjs: a swipe between desktops as the
// trackpad makes it, a desktop added as the person would, what is in front and
// which desktop shows (read every 5 ms), and three plain apps to do it with.
import AppKit
import ApplicationServices
setbuf(stdout, nil)
let sl = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_NOW)
let asv = dlopen("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices", RTLD_NOW)
func sym<T>(_ n: String, _ t: T.Type) -> T { unsafeBitCast(dlsym(sl, n) ?? dlsym(asv, n)!, to: t) }
let cid = sym("SLSMainConnectionID", (@convention(c) () -> UInt32).self)()
let currentSpace = sym("SLSManagedDisplayGetCurrentSpace", (@convention(c) (UInt32, CFString) -> UInt64).self)
let displaySpaces = sym("SLSCopyManagedDisplaySpaces", (@convention(c) (UInt32) -> Unmanaged<CFArray>?).self)
let frontPSN = sym("_SLPSGetFrontProcess", (@convention(c) (UnsafeMutablePointer<UInt64>) -> Int32).self)
let pidOf = sym("GetProcessPID", (@convention(c) (UnsafePointer<UInt64>, UnsafeMutablePointer<Int32>) -> Int32).self)
let expose = sym("CoreDockSendNotification", (@convention(c) (CFString, Int32) -> Void).self)
let moveWindows = sym("SLSMoveWindowsToManagedSpace", (@convention(c) (UInt32, CFArray, UInt64) -> Void).self)
let windowSpaces = sym("SLSCopySpacesForWindows", (@convention(c) (UInt32, Int32, CFArray) -> Unmanaged<CFArray>?).self)
func front() -> Int32 { var p: UInt64 = 0, pid: Int32 = 0; _ = frontPSN(&p); _ = pidOf(&p, &pid); return pid }
func displays() -> [[String: Any]] { (displaySpaces(cid)?.takeRetainedValue() as? [[String: Any]]) ?? [] }
func spaces() -> [UInt64] { ((displays().first?["Spaces"] as? [[String: Any]]) ?? []).compactMap { ($0["id64"] as? NSNumber)?.uint64Value } }
let uuid = (displays().first?["Display Identifier"] as? String) ?? "Main"
func space() -> UInt64 { currentSpace(cid, uuid as CFString) }
func ms() -> Int { Int(DispatchTime.now().uptimeNanoseconds / 1_000_000) }
func say(_ o: [String: Any]) { var o = o; o["t"] = ms(); print(String(data: try! JSONSerialization.data(withJSONObject: o), encoding: .utf8)!) }

if CommandLine.arguments.count > 2, CommandLine.arguments[1] == "app" {
  // A plain app with one window; the key x makes it come forward by itself.
  final class V: NSView {
    override var acceptsFirstResponder: Bool { true }
    override func keyDown(with e: NSEvent) { print(e.characters ?? ""); if e.characters == "x" { NSApp.activate(ignoringOtherApps: true) } }
  }
  let app = NSApplication.shared; app.setActivationPolicy(.regular)
  let x = Double(CommandLine.arguments[3])!
  let w = NSWindow(contentRect: NSRect(x: x, y: 200, width: 380, height: 300), styleMask: [.titled, .closable], backing: .buffered, defer: false)
  w.title = CommandLine.arguments[2]; w.contentView = V(); w.makeFirstResponder(w.contentView); w.makeKeyAndOrderFront(nil)
  DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { app.activate(ignoringOtherApps: true) }
  app.run()
}

func swipe(_ right: Bool) {
  func f(_ n: UInt32) -> CGEventField { CGEventField(rawValue: n)! }
  func ev(_ phase: Int64, _ progress: Double, _ v: Double) {
    let d = CGEvent(source: nil)!, g = CGEvent(source: nil)!
    for (k, n) in [(55, 30), (110, 23), (132, phase), (134, phase), (123, 1), (165, 1), (135, Int64(Float(progress).bitPattern))] as [(UInt32, Int64)] { d.setIntegerValueField(f(k), value: n) }
    d.setDoubleValueField(f(124), value: progress)
    for k in [119, 139] as [UInt32] { d.setDoubleValueField(f(k), value: Double(Float.leastNonzeroMagnitude)) }
    if phase == 4 { for k in [129, 130] as [UInt32] { d.setDoubleValueField(f(k), value: v) } }
    g.setIntegerValueField(f(55), value: 29)
    d.post(tap: .cgSessionEventTap); g.post(tap: .cgSessionEventTap)
  }
  let s = right ? 1.0 : -1.0
  ev(1, 0.02 * s, 0); for i in 1...12 { usleep(16000); ev(2, Double(i) * 0.05 * s, 0) }; usleep(16000); ev(4, 0.62 * s, 8 * s)
}
func key(_ code: CGKeyCode, _ flags: CGEventFlags, _ down: Bool) { let e = CGEvent(keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: code, keyDown: down)!; e.flags = flags; e.post(tap: .cghidEventTap); usleep(25000) }
func find(_ e: AXUIElement, _ id: String, _ depth: Int = 0) -> AXUIElement? {
  var v: CFTypeRef?
  if AXUIElementCopyAttributeValue(e, "AXIdentifier" as CFString, &v) == .success, v as? String == id { return e }
  guard depth < 8, AXUIElementCopyAttributeValue(e, kAXChildrenAttribute as CFString, &v) == .success, let kids = v as? [AXUIElement] else { return nil }
  for k in kids { if let r = find(k, id, depth + 1) { return r } }
  return nil
}
func dock() -> AXUIElement { AXUIElementCreateApplication(NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.dock").first!.processIdentifier) }
func addDesktop() -> [String: Any] {
  let shut = find(dock(), "mc.spaces.add") != nil; let before = spaces(), t0 = ms()
  expose("com.apple.expose.awake" as CFString, 0)
  var add: AXUIElement?; while add == nil && ms() - t0 < 4000 { usleep(10000); add = find(dock(), "mc.spaces.add") }
  let t1 = ms(); var pressed: Int32 = -1
  if let add { pressed = AXUIElementPerformAction(add, kAXPressAction as CFString).rawValue }
  while spaces().count == before.count && ms() - t0 < 6000 { usleep(5000) }
  let t2 = ms(); expose("com.apple.expose.awake" as CFString, 0); usleep(900_000)
  return ["reply": "adddesk", "withoutMissionControl": shut, "buttonAfter": t1 - t0, "pressed": Int(pressed), "madeAfter": t2 - t0, "before": before, "after": spaces()]
}
func windows(_ pid: Int32) -> [Int] { ((CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]]) ?? []).filter { ($0["kCGWindowOwnerPID"] as? Int32) == pid && ($0["kCGWindowLayer"] as? Int) == 0 && (($0["kCGWindowBounds"] as? [String: Double])?["Height"] ?? 0) > 100 }.compactMap { $0["kCGWindowNumber"] as? Int } }
func on(_ wid: Int) -> [UInt64] { ((windowSpaces(cid, 7, [wid] as CFArray)?.takeRetainedValue() as? [NSNumber]) ?? []).map(\.uint64Value) }

Thread.detachNewThread { var f: Int32 = -1, s: UInt64 = 0
  while true { let a = space(), b = front(); if a != s || b != f { s = a; f = b; say(["space": a, "front": Int(b)]) }; usleep(5000) } }
while let line = readLine() {
  let a = line.split(separator: " ").map(String.init)
  switch a[0] {
  case "swipe": swipe(a[1] == "right"); say(["reply": line])
  case "cmdtab": key(55, .maskCommand, true); key(48, .maskCommand, true); key(48, .maskCommand, false); key(55, [], false); say(["reply": line])
  case "adddesk": say(addDesktop())
  case "spaces": say(["reply": "spaces", "all": displays().map { "\($0["Display Identifier"] ?? "?"): \((($0["Spaces"] as? [[String: Any]]) ?? []).map { "\($0["id64"] ?? "?")/t\($0["type"] ?? "?")" })" }, "ids": spaces(), "now": space()])
  case "windows": let ws = windows(Int32(a[1])!); say(["reply": "windows", "windows": ws, "on": ws.map(on)])
  case "move": let w = Int(a[1])!; moveWindows(cid, [w] as CFArray, UInt64(a[2])!); usleep(400_000); say(["reply": "move", "on": on(w)])
  default: say(["reply": "?"])
  }
}
