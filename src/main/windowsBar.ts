// A window's three buttons on Windows while no page draws them (measures
// and document: windowsBarPlan.ts): a clear strip over the page's top, as wide
// as the window, that drags it. Up and away with what the page says
// (shellLights.ts). The main window's, a conversation's own and the Desk's.

import type { BaseWindow, WebContents } from "electron";

import type { Shell } from "./shell";
import { lightLabels, ShellLights } from "./shellLights";
import { slotNoDrag, type LightLabels } from "./shellLightsPlan";
import { onFlat } from "./windowCorners";
import { barCss, barDocument, WINDOWS_BAR, type BarState } from "./windowsBarPlan";

/** Takes the buttons out of a document's own drag region; both places ✕ can end
 *  at, round and flat. */
export const barNoDragCss = (zoom = 1, height: number = WINDOWS_BAR.height): string =>
  slotNoDrag({ right: 0, top: 0, width: 3 * WINDOWS_BAR.button + WINDOWS_BAR.right, height }, zoom);

class WindowsBar extends ShellLights {
  constructor(win: BaseWindow, page: WebContents, labels: LightLabels, height: number) {
    super(win, page, {
      url: barDocument(labels, height),
      bounds: () => ({ x: 0, y: 0, width: win.contentView.getBounds().width, height }),
      noDragCss: (zoom) => barNoDragCss(zoom, height),
    });
    win.contentView.on("bounds-changed", () => this.place());
    this.tell({ flat: false, zoomed: false });
  }

  /** The window went flat, or round again. */
  tell(state: BarState): void {
    this.dress(barCss(state));
    this.place();
  }
}

/** Dresses `win` with them; after the window is cut (windowCorners.ts). `tell`:
 *  the page's `window` event, whether the window is square and whether the
 *  middle button puts it back, at every change. Returns what says it again, for
 *  a page that starts to listen. `height`: the strip's, and the buttons'. */
export function dressWithBar(win: BaseWindow, page: WebContents, shell: Shell, tell: (state: string) => void, height: number = WINDOWS_BAR.height): () => void {
  const bar = new WindowsBar(win, page, lightLabels(shell), height);
  let state = "";
  onFlat(win, (flat) => {
    const zoomed = flat && (win.isMaximized() || win.isFullScreen());
    bar.tell({ flat, zoomed });
    const next = zoomed ? "maximized" : flat ? "snapped" : "windowed";
    if (next === state) return;
    state = next;
    tell(state);
  });
  return () => tell(state);
}
