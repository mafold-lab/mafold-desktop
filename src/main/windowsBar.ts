// The main window's title bar on Windows (ops 12-23): a strip behind the page,
// showing above it (measures and document: windowsBarPlan.ts). frame.ts puts
// the page a bar lower in both layouts, so the page draws no lights and makes
// room for nothing; the window's shape and the blur of what's behind the strip
// are windowCorners.ts's and native/windowShape.c's.
//
// A static picture like the phone layout's bar on macOS: no script, no preload.
// Dragging it moves the window, a double-click maximizes it.

import { readFileSync } from "node:fs";
import { WebContentsView, type BaseWindow, type WebContents } from "electron";

import { log } from "./log";
import { staticPath } from "./paths";
import { wireLights } from "./shellLights";
import type { LightLabels } from "./shellLightsPlan";
import { barCss, barDocument, unreadIn, WINDOWS_BAR, type BarState } from "./windowsBarPlan";

const logo = (): string => {
  try {
    return `data:image/svg+xml;base64,${readFileSync(staticPath("logo.svg")).toString("base64")}`;
  } catch (e) {
    log("the title bar has no logo:", e);
    return "data:,";
  }
};

export class WindowsBar {
  readonly view: WebContentsView;
  private state: BarState = { unread: "", flat: false, zoomed: false };
  /** The style sheet in the document now, and what it says. */
  private key: Promise<string | null> = Promise.resolve(null);
  private said = "";
  private ready = false;

  constructor(
    private readonly win: BaseWindow,
    page: WebContents,
    labels: LightLabels,
  ) {
    this.view = new WebContentsView({
      webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webSecurity: true, spellcheck: false },
    });
    this.view.setBackgroundColor("#00000000");
    const wc = this.view.webContents;
    wireLights(wc, win, page);
    win.once("closed", () => {
      if (!wc.isDestroyed()) wc.close();
    });
    wc.on("did-finish-load", () => {
      this.ready = true;
      this.say();
    });
    void wc.loadURL(barDocument(labels, logo())).catch((err: unknown) => log("title bar failed to load:", String(err)));
  }

  /** Across the window, `flat` or not (maximized, snapped, full screen). */
  place(width: number, flat: boolean): void {
    if (this.win.isDestroyed()) return;
    const side = flat ? 0 : WINDOWS_BAR.side;
    this.view.setBounds({ x: side, y: 0, width: Math.max(0, width - 2 * side), height: WINDOWS_BAR.tall });
    this.state = { ...this.state, flat, zoomed: this.win.isMaximized() || this.win.isFullScreen() };
    this.say();
  }

  /** The window's title changed (window.ts): the count in it. */
  retitle(title: string): void {
    this.state = { ...this.state, unread: unreadIn(title) };
    this.say();
  }

  private say(): void {
    const wc = this.view.webContents;
    const css = barCss(this.state);
    if (!this.ready || wc.isDestroyed() || css === this.said) return;
    this.said = css;
    // One after another: the new one in before the old one goes.
    this.key = this.key.then(async (before) => {
      const key = await wc.insertCSS(css);
      if (before) await wc.removeInsertedCSS(before);
      return key;
    }).catch(() => null);
  }
}
