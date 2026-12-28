// The window's own corners (flag `windowCorners`, macOS; ops 11-07: the four
// corners follow the chat list's, in the system's continuous curve, not a
// circle). The system's corners have no setting, so the window is made
// see-through and cut as a whole (native/windowCut.m, frame.ts). See-through is
// decided when a window is made, so the flag can't reach one that exists: the
// page says what it reads on every load (bridge.ts `setWindowCorners`), and the
// next launch makes that window. Off, nothing saved, or a cut that won't load
// is the system's.
//
// The line round a dark window stays, on purpose. It is part of the system's
// shadow, not of the window: the window server draws both, round whatever shape
// the window has, over its pixels (real macOS 26, CI 11-07: a rim of #49494b on
// a #1C1C1E window with a shadow, on any corners; none without). Losing the line
// means losing the shadow, and ops 11-07 kept the shadow.
//
// That shadow is also what a see-through window costs: the window server works
// it out from the window's pixels again whenever anything in the window draws
// (ops's Mac 12-09, a caret blinking in a cut test window: 8–9% of the GPU).
// With flag `windowCornerShadow` too, each cut also tells macOS the corner it
// makes (`shape`), and macOS draws the shadow and its line from that shape, as
// it does for an opaque window: 1% on the same test, and the corner within a
// pixel of the cut one (ops 12-09: today's corners, or nothing ships). That
// answers private AppKit methods, so it is only on the macOS it was tried on
// (`shapeSafe`), and a launch that dies while shaping makes the next one of
// its version cut only (`window-corners-trial.json`).
//
// Windows (ops 12-22 「A · 跟 Mac 一样」): the same corner on a see-through
// window too, always, no flag: Windows' own is 8, square on Windows 10, and
// takes no other size. There the content is cut (`setBorderRadius`: the list's
// frame is a circle on Windows, so this is one as well) and native/windowShape.c
// gives the window back what being see-through costs it: shadow, snapping,
// maximizing, the resize border. Maximized, snapped or full screen it is
// square, as Windows' own windows are. A launch that dies making one makes the
// next of its version an ordinary window, as on macOS.
//
// Pure except for the file reads/writes and the native module at the edges,
// like appearance.ts. Both ends of the file hand over the userData directory.

import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { screen, type BaseWindow, type Rectangle, type View } from "electron";

import type { WindowCorners } from "../shared/desktopHost.generated";

import type { Os } from "./chrome";
import { log } from "./log";
import { nativePath } from "./paths";

/** In userData, beside window-state.json. */
const file = (dir: string) => join(dir, "window-corners.json");

/** Written when a launch first tells macOS a corner, gone once it has lived
 *  `TRIAL_MS` or quit: still there at the next launch of the same version,
 *  that launch died shaping. */
const trialFile = (dir: string) => join(dir, "window-corners-trial.json");
const TRIAL_MS = 15_000;

/** A see-through window's background: what shows in the cut corners. */
export const CLEAR = "#00000000";

/** Cuts a whole window to a corner, in points, or each corner to its own;
 *  0 leaves the system's. */
export type WindowCut = (win: BaseWindow, corner: number | WindowCorners) => void;

/** What the page last said (bridge.ts): `on` — flag `windowCorners`,
 *  `shadow` — flag `windowCornerShadow`. */
export type SavedCorners = { on: boolean; shadow: boolean };

export function readSavedCorners(dir: string): SavedCorners {
  try {
    const s = JSON.parse(readFileSync(file(dir), "utf8")) as { on?: unknown; shadow?: unknown } | null;
    return { on: s?.on === true, shadow: s?.shadow === true };
  } catch {
    return { on: false, shadow: false };
  }
}

export function readWindowCorners(dir: string): boolean {
  return readSavedCorners(dir).on;
}

export function saveWindowCorners(dir: string, saved: SavedCorners): void {
  try {
    writeFileSync(file(dir), JSON.stringify(saved));
  } catch (e) {
    log("could not save the window's corners:", e);
  }
}

/** Where telling macOS the corner was tried: macOS 26.2 (ops's Mac, 12-09) and
 *  on. `system` is process.getSystemVersion(). */
export function shapeSafe(system: string): boolean {
  const [major = 0, minor = 0] = system.split(".").map((n) => Number.parseInt(n, 10) || 0);
  return major > 26 || (major === 26 && minor >= 2);
}

/** Whether a window cut now also tells macOS its corner. `version` is the
 *  shell's. */
export function readCornerShadow(dir: string, system: string, version: string): boolean {
  if (!readSavedCorners(dir).shadow || !shapeSafe(system)) return false;
  if (readTrial(dir) === version) {
    log("the last launch died shaping its window: cut only");
    return false;
  }
  return true;
}

/** The version of an earlier launch that died shaping; this launch's own
 *  trial is not one. */
function readTrial(dir: string): string | null {
  try {
    const t = JSON.parse(readFileSync(trialFile(dir), "utf8")) as { version?: unknown; pid?: unknown } | null;
    return typeof t?.version === "string" && t.pid !== process.pid ? t.version : null;
  } catch {
    return null;
  }
}

let trial = false;

/** The trial of this launch's shaping (`trialFile`), once. */
function startTrial(dir: string, version: string): void {
  if (trial) return;
  trial = true;
  const end = () => rmSync(trialFile(dir), { force: true });
  try {
    writeFileSync(trialFile(dir), JSON.stringify({ version, pid: process.pid }));
  } catch (e) {
    log("could not note the window's shaping:", e);
    return;
  }
  setTimeout(end, TRIAL_MS).unref();
  process.once("exit", end);
}

type Native = {
  cut(handle: Buffer, radius: number): boolean;
  shape?(handle: Buffer, radius: number): boolean;
  shapeEach?(handle: Buffer, tl: number, tr: number, br: number, bl: number): boolean;
};

let native: Native | null | undefined;

/** native/windowCut.node, loaded once: null if it won't. */
function loadNative(): Native | null {
  if (native !== undefined) return native;
  const m = { exports: {} as Native };
  try {
    process.dlopen(m, nativePath("windowCut.node"));
    native = m.exports;
    log("the window's corner cut is loaded");
  } catch (e) {
    log("the window's corner cut did not load:", e);
    native = null;
  }
  return native;
}

/** The cut (native/windowCut.m), or null if it won't load: a window with no cut
 *  to make is an ordinary one, not a see-through one with no corners. Each cut
 *  also tells macOS the corner when `readCornerShadow` says so. */
export function windowCut(dir: string, system: string, version: string): WindowCut | null {
  const loaded = loadNative();
  if (!loaded) return null;
  const mac = macCut(loaded, dir, system, version);
  return (win, corner) => {
    mac(win, corner);
    // The system's shadow is the window's shape, read once until it's told.
    win.invalidateShadow();
  };
}

function macCut(loaded: Native, dir: string, system: string, version: string): WindowCut {
  const { cut, shape } = loaded;
  const shaped = shape && readCornerShadow(dir, system, version) ? shape : null;
  const each = shaped && loaded.shapeEach ? loaded.shapeEach : null;
  return (win, corner) => {
    const handle = win.getNativeWindowHandle();
    // Each corner its own (the window in its tabs, ops 12-21): only macOS's own
    // shape has corners of their own, and it cuts the window and draws its
    // shadow from that one shape (native/windowCut.m `shapeEach`), so the layer
    // is not cut. Where macOS isn't told corners, all four take the smallest.
    if (typeof corner === "object") {
      if (each) {
        startTrial(dir, version);
        if (each(handle, corner.tl, corner.tr, corner.br, corner.bl)) {
          cut(handle, 0);
          return;
        }
        log("macOS did not take the window's corners");
      }
      corner = Math.min(corner.tl, corner.tr, corner.br, corner.bl);
    }
    if (!cut(handle, corner)) {
      log("the window has no layer to cut");
      return;
    }
    if (!shaped) return;
    startTrial(dir, version);
    if (!shaped(handle, corner)) log("macOS did not take the window's corner");
  };
}

type WindowsNative = {
  cut(handle: Buffer, corner: number): boolean;
  /** 2 maximized, 1 snapped or full screen, 0 neither. */
  flat(handle: Buffer): number;
  zoom(handle: Buffer, on: number): boolean;
  normal(handle: Buffer): [number, number, number, number] | false;
  /** Not in the binaries up to 0.1.54, which a desktop.js@ also reaches. */
  badge?(handle: Buffer, rgba: Buffer, size: number, says: string): boolean;
};

let windowsNative: WindowsNative | null | undefined;

/** native/windowShape.node, loaded once: null if it won't. */
function loadWindowsNative(): WindowsNative | null {
  if (windowsNative !== undefined) return windowsNative;
  const m = { exports: {} as Partial<WindowsNative> };
  try {
    process.dlopen(m, nativePath("windowShape.node"));
    const { cut, flat, zoom, normal, badge } = m.exports;
    if (!cut || !flat || !zoom || !normal) throw new Error("it has not all it should");
    windowsNative = { cut, flat, zoom, normal, badge };
    log("the window's shape is loaded");
  } catch (e) {
    log("the window's shape did not load:", e);
    windowsNative = null;
  }
  return windowsNative;
}

/** A picture (straight RGBA, `size`×`size`) on the window's taskbar button, as
 *  large as it is: false if this binary can't. */
export function taskbarBadge(win: BaseWindow, rgba: Uint8Array, size: number, says: string): boolean {
  return loadWindowsNative()?.badge?.(win.getNativeWindowHandle(), Buffer.from(rgba), size, says) ?? false;
}

/** Windows' cut windows: how round each is drawn now. */
const shaped = new WeakMap<BaseWindow, { asked: number; heard: ((flat: boolean) => void) | null; round(): void }>();
const FLATTENS = ["resize", "move", "maximize", "unmaximize", "restore", "show", "enter-full-screen", "leave-full-screen"] as const;
/** Windows says a window is snapped a moment after it moved it there. */
const SNAP_SETTLES_MS = 120;

function windowsCut(dir: string, version: string): WindowCut | null {
  if (readTrial(dir) === version) {
    log("the last launch died shaping its window: Windows' own corners");
    return null;
  }
  const loaded = loadWindowsNative();
  if (!loaded) return null;
  return (win, corner) => {
    const s = shaped.get(win) ?? shapeWindow(win, loaded, dir, version);
    s.asked = typeof corner === "object" ? Math.min(corner.tl, corner.tr, corner.br, corner.bl) : corner;
    if (!loaded.cut(win.getNativeWindowHandle(), s.asked)) log("the window did not take its shape");
    s.round();
  };
}

function shapeWindow(win: BaseWindow, native: WindowsNative, dir: string, version: string) {
  startTrial(dir, version);
  const handle = () => win.getNativeWindowHandle();
  const drawn = new WeakMap<View, number>();
  const draw = (v: View, r: number) => {
    if ((drawn.get(v) ?? 0) === r) return;
    drawn.set(v, r);
    v.setBorderRadius(r);
  };
  const s = {
    asked: 0,
    heard: null as ((flat: boolean) => void) | null,
    // A radius cuts the view it is set on and none of those in it: the root,
    // and each view that stands in one of the window's corners.
    round: () => {
      if (win.isDestroyed()) return;
      const flat = native.flat(handle()) > 0;
      const r = flat ? 0 : s.asked;
      const root = win.contentView;
      const { width, height } = root.getBounds();
      draw(root, r);
      s.heard?.(flat);
      for (const v of root.children) {
        const b = v.getBounds();
        const [left, right, top, bottom] = [b.x <= 0, b.x + b.width >= width, b.y <= 0, b.y + b.height >= height];
        draw(v, (left || right) && (top || bottom) ? r : 0);
      }
    },
  };
  shaped.set(win, s);
  // Electron gives a see-through window the display's size for full screen and
  // goes on saying it is not in it: nothing would leave it again. Asked for it
  // twice (the window's, then a clip's), it forgets the size to go back to.
  let full = false;
  let before: { bounds: Rectangle; zoomed: boolean } | null = null;
  win.prependListener("enter-full-screen", () => {
    if (!full) before = { bounds: win.getNormalBounds(), zoomed: win.isMaximized() };
    full = true;
    // Told before Electron gives it that size, which Windows keeps a maximized
    // window from taking, and remembers as the one to go back to.
    if (before?.zoomed) native.zoom(handle(), -1);
  });
  win.prependListener("leave-full-screen", () => {
    full = false;
    const back = before;
    before = null;
    if (!back) return;
    setImmediate(() => {
      if (win.isDestroyed() || full) return;
      win.setBounds(back.bounds);
      if (back.zoomed) win.maximize();
    });
  });
  win.isFullScreen = () => full;
  // Chromium resizes a frameless window by the 5 px inside its edges, and the
  // upper half of the buttons in the top strip (windowsBar.ts) goes with them.
  // The native half has a resize border outside, as every window of Windows has,
  // and its own styles for snapping, so for Electron this one doesn't resize.
  // For such a one Electron holds the size at whatever it last set: let go again.
  let smallest = win.getMinimumSize() as [number, number];
  const minimum = win.setMinimumSize.bind(win);
  win.setMinimumSize = (w, h) => minimum(...(smallest = [w, h]));
  win.setResizable(false);
  const letGo = () => {
    if (!win.getMaximumSize().some(Boolean)) return;
    win.setMaximumSize(0, 0);
    minimum(...smallest);
  };
  // To the size it has already there is no `resize` to hear (`follow`).
  for (const name of ["setBounds", "setSize", "setContentBounds", "setContentSize", "setPosition"] as const) {
    const set = (win[name] as (...a: unknown[]) => void).bind(win);
    Object.assign(win, { [name]: (...a: unknown[]) => (set(...a), letGo()) });
  }
  let later: NodeJS.Timeout | null = null;
  const follow = () => {
    if (win.isDestroyed()) return;
    letGo();
    s.round();
    if (later) clearTimeout(later);
    later = setTimeout(s.round, SNAP_SETTLES_MS);
  };
  for (const ev of FLATTENS) win.on(ev as "resize", follow);
  win.once("closed", () => later && clearTimeout(later));
  // Electron gives a see-through window the work area's size for maximized, and
  // takes one of that size for it. Windows does it itself again, and knows.
  win.maximize = () => void native.zoom(handle(), 1);
  win.unmaximize = () => void native.zoom(handle(), 0);
  win.isMaximized = () => native.flat(handle()) === 2;
  win.getNormalBounds = () => {
    if (!win.isMaximized() && !win.isMinimized()) return win.getBounds();
    const r = native.normal(handle());
    return r ? screen.screenToDipRect(null, { x: r[0], y: r[1], width: r[2], height: r[3] }) : win.getBounds();
  };
  return s;
}

/** A view was put in the window, or moved in it: round it too, where it stands
 *  in a corner. */
export const roundViews = (win: BaseWindow): void => shaped.get(win)?.round();

/** Whether a window of Windows' is flat (maximized, snapped, full screen), now
 *  and after every change; one that isn't cut can't tell it is snapped. */
export function onFlat(win: BaseWindow, fn: (flat: boolean) => void): void {
  const s = shaped.get(win);
  if (s) {
    s.heard = fn;
    s.round();
    return;
  }
  const tell = () => !win.isDestroyed() && fn(win.isMaximized() || win.isFullScreen());
  for (const ev of FLATTENS) win.on(ev as "resize", tell);
  tell();
}

/** What cuts this OS's windows, or null for ordinary ones: macOS with the flag
 *  on, Windows always. A window is made see-through for it, so whoever makes
 *  one asks first. */
export function cutFor(os: Os, dir: string, version: string): WindowCut | null {
  if (os === "macos") return readWindowCorners(dir) ? windowCut(dir, process.getSystemVersion(), version) : null;
  return os === "windows" ? windowsCut(dir, version) : null;
}
