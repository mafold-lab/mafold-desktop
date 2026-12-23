// The main window's three buttons on Windows while no page draws them (measures
// and document: windowsBarPlan.ts): a clear strip over the page's top, as wide
// as the window, that drags it. Up and away with what the page says, like the
// lights of the other windows (shellLights.ts).

import type { BaseWindow, WebContents } from "electron";

import { ShellLights } from "./shellLights";
import { slotNoDrag, type LightLabels } from "./shellLightsPlan";
import { barCss, barDocument, WINDOWS_BAR, type BarState } from "./windowsBarPlan";

/** Takes the buttons out of a document's own drag region; both places ✕ can end
 *  at, round and flat. */
export const barNoDragCss = (zoom = 1): string =>
  slotNoDrag({ right: 0, top: 0, width: 3 * WINDOWS_BAR.button + WINDOWS_BAR.right, height: WINDOWS_BAR.height }, zoom);

export class WindowsBar extends ShellLights {
  constructor(win: BaseWindow, page: WebContents, labels: LightLabels) {
    super(win, page, {
      url: barDocument(labels),
      bounds: () => ({ x: 0, y: 0, width: win.contentView.getBounds().width, height: WINDOWS_BAR.height }),
      noDragCss: barNoDragCss,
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
