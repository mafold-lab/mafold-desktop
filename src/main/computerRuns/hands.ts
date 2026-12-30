// The person's own hands, and the words in a picture: what macOS tells only
// native code (native/hands.m). An older binary running this JavaScript
// (`desktop.js@`) has none of it, and then lends no apps at all (index.ts).

import { systemPreferences } from "electron";

import { log } from "../log";
import { nativePath } from "../paths";

/** The person did this in that process: nothing of what they typed, but
 *  whether it was Escape. The driver's own presses are never here. "front":
 *  another app came to the front, by whoever's doing (pid 0). */
export interface Hand {
  kind: "press" | "scroll" | "key" | "front";
  pid: number;
  esc: boolean;
}

/** A window's picture. */
export interface Taken {
  jpeg: Buffer;
  w: number;
  h: number;
}

export interface Hands {
  /** One listener at a time; null for none. False: macOS gives it nothing. */
  watch(on: ((h: Hand) => void) | null): boolean;
  /** The words at a point of a picture: "" for none, null where it can't be read. */
  read(jpeg: Buffer, x: number, y: number): Promise<string | null>;
  /** The whole of a window, on whatever desktop, its longer side `side` at
   *  most; null where macOS gives none. */
  picture(window: number, side: number): Promise<Taken | null>;
}

interface Native {
  watch(cb: ((kind: Hand["kind"], pid: number, esc: boolean) => void) | null): boolean;
  read(jpeg: Buffer, x: number, y: number): Promise<string | null>;
  /** Not in a binary older than this JavaScript. */
  picture?(window: number, side: number): Promise<Taken | null>;
}

let fronts: number | null = null;
/** macOS says each time an app comes to the front. */
export function watchFronts(on: (() => void) | null): void {
  if (process.platform !== "darwin") return;
  if (fronts !== null) systemPreferences.unsubscribeWorkspaceNotification(fronts);
  fronts = on && systemPreferences.subscribeWorkspaceNotification("NSWorkspaceDidActivateApplicationNotification", on);
}

/** `test`: a stand-in's path, for the suite. */
export function loadHands(test?: string): Hands | null {
  const m = { exports: {} as Native };
  try {
    process.dlopen(m, nativePath("hands.node"));
  } catch (e) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    if (test) m.exports = require(test) as Native;
    else {
      log("the hands did not load:", e);
      return null;
    }
  }
  const n = m.exports;
  return {
    watch: (on) => {
      watchFronts(on && (() => on({ kind: "front", pid: 0, esc: false })));
      return n.watch(on && ((kind, pid, esc) => on({ kind, pid, esc })));
    },
    read: (jpeg, x, y) => n.read(jpeg, x, y),
    picture: async (window, side) => (await n.picture?.(window, side)) ?? null,
  };
}
