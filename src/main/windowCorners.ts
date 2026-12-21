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
// Pure except for the file reads/writes and the native module at the edges,
// like appearance.ts. Both ends of the file hand over the userData directory.

import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BaseWindow } from "electron";

import type { WindowCorners } from "../shared/desktopHost.generated";

import { log } from "./log";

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
    process.dlopen(m, join(__dirname, "..", "native", "windowCut.node"));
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
