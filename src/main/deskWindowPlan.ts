// Where the Desk's window goes, and what waits for its page. Pure except for
// the file read/write at the edges, like chatWindowPlan.ts;
// test/deskWindowPlan.spec.ts covers it.

import { readFileSync, writeFileSync } from "node:fs";

import { MIN_SIZE, type Bounds } from "./windowState";
import { DESK_DRAG_FRAME, DESK_FRAME, isDeskFrame } from "../shared/desktopHost.generated";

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

/** What a window the main page opens under one of the Desk's names is
 *  (security.ts): the kept Desk (`DESK_FRAME`), another Desk (`deskFrame(n)`,
 *  `desk-tabs`), or the drag layer — each blank, as the page draws them.
 *  Null for anything else, which goes the way every other window does. */
export type DeskOpenKind = { desk: string } | "drag" | "refused";

export function deskOpenKind(frameName: string, url: string): DeskOpenKind | null {
  const ours = frameName === DESK_DRAG_FRAME || isDeskFrame(frameName);
  if (!ours) return null;
  if (url !== "about:blank") return "refused";
  return frameName === DESK_DRAG_FRAME ? "drag" : { desk: frameName };
}

/** True for the kept Desk's name, as against the others' (`desk-tabs`). */
export const isKeptDesk = (frame: string) => frame === DESK_FRAME;

/** The numbers in a `window.open` features string the page placed a Desk
 *  with: `left` / `top` (screen points, what `deskPointer` gives as sx / sy)
 *  and, if it asks, `width` / `height` (points). Anything else is ignored. */
export function readOpenFeatures(features: string): { left?: number; top?: number; width?: number; height?: number } {
  const out: { left?: number; top?: number; width?: number; height?: number } = {};
  for (const m of features.matchAll(/(?:^|[\s,;])(left|top|width|height)\s*=\s*(-?\d+(?:\.\d+)?)(?=$|[\s,;])/gi)) {
    const n = Number(m[2]);
    if (!Number.isFinite(n) || Math.abs(n) > 1_000_000) continue;
    const k = m[1].toLowerCase() as "left" | "top" | "width" | "height";
    if ((k === "width" || k === "height") && n <= 0) continue;
    out[k] = Math.round(n);
  }
  return out;
}

/** The work area a point is on, or the nearest one to it (a point between two
 *  displays, or off them all). Null only without displays. */
export function areaAt(p: { x: number; y: number }, areas: Bounds[]): Bounds | null {
  let best: Bounds | null = null;
  let bestD = Infinity;
  for (const a of areas) {
    const dx = p.x < a.x ? a.x - p.x : p.x >= a.x + a.width ? p.x - (a.x + a.width - 1) : 0;
    const dy = p.y < a.y ? a.y - p.y : p.y >= a.y + a.height ? p.y - (a.y + a.height - 1) : 0;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      best = a;
      bestD = d;
    }
  }
  return best;
}

/** Where another Desk opens (`desk-tabs`): its top-left where the page asked
 *  (a tab dropped there), at the size asked or `size`, and wholly on the work
 *  area of the display that point is on — moved in, and made smaller only if
 *  the area is smaller than it. Asked no place, it opens beside `from` (the
 *  main window), as the kept one first does. */
export function placeDesk(
  asked: { left?: number; top?: number; width?: number; height?: number },
  size: { width: number; height: number },
  areas: Bounds[],
  from: Bounds,
): Bounds {
  const width0 = Math.max(MIN_SIZE.width, asked.width ?? size.width);
  const height0 = Math.max(MIN_SIZE.height, asked.height ?? size.height);
  const at = { x: asked.left ?? from.x + 40, y: asked.top ?? from.y + 40 };
  const area = areaAt(at, areas);
  if (!area) return { ...at, width: width0, height: height0 };
  const width = Math.min(width0, area.width);
  const height = Math.min(height0, area.height);
  const x = Math.min(Math.max(at.x, area.x), area.x + area.width - width);
  const y = Math.min(Math.max(at.y, area.y), area.y + area.height - height);
  return { x, y, width, height };
}
