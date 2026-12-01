// Where the Desk's window goes, and what waits for its page. Pure except for
// the file read/write at the edges, like chatWindowPlan.ts;
// test/deskWindowPlan.spec.ts covers it.

import { readFileSync, writeFileSync } from "node:fs";

import type { Bounds } from "./windowState";

/** In userData, beside chat-windows.json. */
export const DESK_WINDOW_FILE = "desk-window.json";
/** A first Desk: a page to read, beside the main window's chat. */
export const DESK_SIZE = { width: 1100, height: 760 };
/** The most that waits for a page that hasn't listened yet: a person doesn't
 *  open more before the window has loaded, a page that never listens does. */
const INBOX_MAX = 32;

const isBounds = (v: unknown): v is Bounds => {
  const o = v as Bounds | null;
  return !!o && ["x", "y", "width", "height"].every((k) => Number.isFinite(o[k as keyof Bounds]));
};

export function readDeskWindow(file: string): Bounds | null {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as { bounds?: unknown };
    return isBounds(v.bounds) ? v.bounds : null;
  } catch {
    return null;
  }
}

export function writeDeskWindow(file: string, bounds: Bounds): void {
  try {
    writeFileSync(file, JSON.stringify({ bounds }));
  } catch {
    /* not worth failing anything over */
  }
}

/** What the main page handed the Desk, in order, until its page listens. */
export class DeskInbox {
  private held: string[] = [];

  add(open: string): void {
    this.held.push(open);
    if (this.held.length > INBOX_MAX) this.held = this.held.slice(-INBOX_MAX);
  }

  /** Everything waiting, oldest first; the inbox is empty after. */
  take(): string[] {
    const out = this.held;
    this.held = [];
    return out;
  }
}
