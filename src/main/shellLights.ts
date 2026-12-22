// The window's lights while no page draws them, on Windows. A window without
// the system's title bar has no system buttons there either (macOS keeps its
// own, which the shell shows and hides: `setWindowButtonVisibility`). So
// before the page has loaded, on the offline page, and after a renderer died,
// the shell draws the three in the page's slot — a small view over the page —
// and takes them away once the page says it draws them (bridge.ts). In the
// phone layout they are in the shell's own bar instead (frame.ts).

import { WebContentsView, type BaseWindow, type WebContents } from "electron";

import { TRAFFIC_PILL, type Os } from "./chrome";
import { log } from "./log";
import type { Shell } from "./shell";
import { lightAction, slotDocument, slotNoDragCss, type LightLabels } from "./shellLightsPlan";
import { actOnWindow } from "./windowActions";

export const lightLabels = (shell: Shell): LightLabels => ({
  close: shell.strings.t("desktop.menu.close"),
  minimize: shell.strings.t("desktop.menu.minimize"),
  zoom: shell.strings.t("desktop.window.maximize"),
});

/** A press on one of the shell's lights in `view` works the window; the view
 *  goes nowhere, opens nothing, and gives the keyboard back to the page. */
export function wireLights(view: WebContents, win: BaseWindow, page: WebContents): void {
  view.on("will-navigate", (e) => {
    e.preventDefault();
    const a = lightAction(e.url);
    if (a) actOnWindow(win, a);
  });
  view.setWindowOpenHandler(() => ({ action: "deny" }));
  view.on("focus", () => {
    if (!page.isDestroyed()) page.focus();
  });
}

const byWindow = new WeakMap<BaseWindow, ShellLights>();

export class ShellLights {
  /** In the window now. Taken down it is closed too: a page's lights stay up
   *  for days, and a view kept for later is a renderer kept with it. */
  private view: WebContentsView | null = null;
  private wanted = true;
  private inBar = false;
  /** The page's document has the slot out of its drag region, by this key. */
  private css: Promise<string | null> | null = null;

  constructor(
    private readonly win: BaseWindow,
    private readonly page: WebContents,
    private readonly labels: LightLabels,
  ) {
    win.once("closed", () => this.takeDown());
    // A new document knows nothing of the slot, nor has it drawn any lights.
    page.on("did-navigate", () => {
      this.css = null;
      this.wanted = true;
      this.apply();
    });
    page.on("render-process-gone", () => {
      this.css = null;
      this.wanted = true;
      this.apply();
    });
    byWindow.set(win, this);
    this.apply();
  }

  /** In the slot now (the tests look). */
  get shown(): boolean {
    return !!this.view;
  }

  /** The page draws them (false) or doesn't (true). */
  show(on: boolean): void {
    if (this.wanted === on) return;
    this.wanted = on;
    this.apply();
  }

  /** The shell's bar is up, with the lights in it (frame.ts). */
  bar(up: boolean): void {
    if (this.inBar === up) return;
    this.inBar = up;
    this.apply();
  }

  /** Over whatever was added to the window since (the loading cover). */
  raise(): void {
    if (this.view && !this.win.isDestroyed()) this.win.contentView.addChildView(this.view);
  }

  private apply(): void {
    if (this.win.isDestroyed()) return;
    const on = this.wanted && !this.inBar;
    if (on && !this.view) this.putUp();
    else if (!on) this.takeDown();
    this.clearSlot(on);
  }

  private putUp(): void {
    const view = new WebContentsView({
      webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webSecurity: true, spellcheck: false },
    });
    this.view = view;
    view.setBackgroundColor("#00000000");
    view.setBounds({ x: TRAFFIC_PILL.left, y: TRAFFIC_PILL.top, width: TRAFFIC_PILL.width, height: TRAFFIC_PILL.height });
    wireLights(view.webContents, this.win, this.page);
    this.win.contentView.addChildView(view);
    void view.webContents.loadURL(slotDocument(this.labels)).catch((err: unknown) => log("window lights failed to load:", String(err)));
  }

  private takeDown(): void {
    const view = this.view;
    this.view = null;
    if (!view) return;
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  private clearSlot(on: boolean): void {
    const page = this.page;
    if (on === !!this.css || page.isDestroyed()) return;
    if (on) {
      this.css = page.insertCSS(slotNoDragCss(page.getZoomFactor())).catch(() => null);
      return;
    }
    const css = this.css;
    this.css = null;
    void css?.then((key) => (key && !page.isDestroyed() ? page.removeInsertedCSS(key) : undefined)).catch(() => {});
  }
}

/** Show or hide the lights that aren't the page's: the system's on macOS, the
 *  shell's on Windows. Elsewhere the system's frame has its own. */
export function showWindowButtons(win: BaseWindow, os: Os, shown: boolean): void {
  if (win.isDestroyed()) return;
  if (os === "macos") win.setWindowButtonVisibility(shown);
  else byWindow.get(win)?.show(shown);
}

/** For the tests: that window's lights are in their slot. */
export const shellLightsShown = (win: BaseWindow): boolean => !!byWindow.get(win)?.shown;
