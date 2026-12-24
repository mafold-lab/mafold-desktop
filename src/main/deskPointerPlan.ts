// What is under a tab held out of its window (`desk-tabs`, deskDrag.ts): which
// of the app's windows the pointer is over, and where in it. Pure, like
// deskWindowPlan.ts; test/deskPointerPlan.spec.ts covers it.
//
// The page knows the pointer only as its events say it — `screenX` / `screenY`.
// Chromium gives those in the screen's points (DIP), whatever the page's zoom
// (as `window.screenX` and `screen.width`): e2e/deskTabs.spec.ts measures it,
// at zoom 1.5. Points are what windows are placed in; the shell turns them
// into CSS px for the page of the window the pointer is over, and the layer's.

import type { Bounds } from "./windowState";
import { areaAt } from "./deskWindowPlan";
import type { DeskPointer } from "../shared/desktopHost.generated";

/** One window a tab can be dropped on: its page's box on the screen (points),
 *  how far that page is zoomed, and when it last had the keyboard (0: never). */
export interface DropWindow {
  /** `"main"`, or a drawn Desk's frame name. */
  id: string;
  rect: Bounds;
  zoom: number;
  focusedAt: number;
}

/** A pointer event's `screenX` / `screenY`, in points: as they are — the
 *  page's zoom doesn't enter into them. */
export const pointerPoints = (screenX: number, screenY: number) => ({ x: screenX, y: screenY });

const inside = (p: { x: number; y: number }, r: Bounds) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

/** The window under `p`: where several are, the one used last (it is in
 *  front of the others, as far as the app can know). */
export function windowAt(p: { x: number; y: number }, windows: DropWindow[]): DropWindow | null {
  let best: DropWindow | null = null;
  for (const w of windows) if (inside(p, w.rect) && (!best || w.focusedAt > best.focusedAt)) best = w;
  return best;
}

/** Where the drag layer lies: over the whole display the point is on (or the
 *  nearest one). */
export const layerDisplay = (p: { x: number; y: number }, displays: Bounds[]): Bounds | null => areaAt(p, displays);

/** Everything `deskPointer` answers, from the point (points), the windows,
 *  and the drag layer's box and zoom. */
export function pointerAnswer(p: { x: number; y: number }, windows: DropWindow[], layer: { rect: Bounds; zoom: number }): DeskPointer {
  const w = windowAt(p, windows);
  return {
    over: w?.id ?? null,
    x: w ? (p.x - w.rect.x) / w.zoom : 0,
    y: w ? (p.y - w.rect.y) / w.zoom : 0,
    lx: (p.x - layer.rect.x) / layer.zoom,
    ly: (p.y - layer.rect.y) / layer.zoom,
    sx: p.x,
    sy: p.y,
  };
}
