// A tab held out of its window (`desk-tabs`, ops 12-02: tabs dragged between
// the main window and the Desks, and out into Desks of their own).
//
// While the person carries a tab past the edge of the window it was in, it is
// drawn in the drag layer: a window the main page opens itself —
// `window.open("about:blank", DESK_DRAG_FRAME)`, once — and draws the tab
// into, as it draws a Desk (deskWindow.ts). It has no frame and no ground of
// its own, lies over every window, the Desks' full screens too, and is never
// pressed or focused: the pointer goes through it to whatever is under it,
// and the keyboard stays where it was. `drag("show")` lays it over the whole
// display the pointer is on; `drag("hide")` puts it away.
//
// The page follows the pointer by its own events (pointer capture keeps them
// coming outside its window) and asks `pointer(screenX, screenY)` what is
// under it: the main window, one of the Desks it draws, or nothing — where
// several are, the one used last — and where, in that window's page and in
// the layer's. The layer follows the pointer from display to display.

import { BaseWindow, BrowserWindow, screen, type BrowserWindowConstructorOptions, type WebContents } from "electron";

import { layerDisplay, pointerAnswer, pointerPoints, type DropWindow } from "./deskPointerPlan";
import { log, redact } from "./log";
import { PARTITION } from "./security";
import type { Shell } from "./shell";
import type { Bounds } from "./windowState";
import type { DeskDragAction, DeskPointer } from "../shared/desktopHost.generated";

/** When each window a tab may land on last had the keyboard. */
const focusedAt = new WeakMap<BaseWindow, number>();

/** Note when `win` comes to the front: where windows overlap, a tab lands on
 *  the one used last (there is no asking the system which is in front). */
export function watchFocus(win: BaseWindow): void {
  if (win.isFocused()) focusedAt.set(win, Date.now());
  win.on("focus", () => focusedAt.set(win, Date.now()));
}

const sameBounds = (a: Bounds, b: Bounds) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export class DeskDragLayer {
  private win: BrowserWindow | null = null;
  /** Where the pointer was last said to be (points), since the layer last went away. */
  private last: { x: number; y: number } | null = null;

  constructor(
    private readonly shell: Shell,
    private readonly os: "macos" | "windows" | "linux",
  ) {
    const main = shell.window;
    if (main && !main.isDestroyed()) watchFocus(main);
  }

  get page(): WebContents | null {
    const w = this.win;
    return w && !w.isDestroyed() ? w.webContents : null;
  }

  owns(contents: WebContents): boolean {
    return !!this.page && this.page === contents;
  }

  isShown(): boolean {
    const w = this.win;
    return !!w && !w.isDestroyed() && w.isVisible();
  }

  /** The main page asks for the window it opened under `DESK_DRAG_FRAME`:
   *  what it gets, or null while one is open. */
  options(): BrowserWindowConstructorOptions | null {
    if (this.page) return null;
    const mac = this.os === "macos";
    return {
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      // macOS: placed on the whole display, over the menu bar, as asked —
      // a window with no frame goes where it is put (Electron's own).
      ...(mac ? { enableLargerThanScreen: true, roundedCorners: false } : {}),
      title: "",
      // The main page's session, to write in it; nothing in it loads, nothing
      // in it is a site. No preload: it has no host.
      webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false },
    };
  }

  /** The window the main page just opened under `DESK_DRAG_FRAME`. */
  adopt(win: BrowserWindow): void {
    if (this.page) {
      win.destroy();
      return;
    }
    this.win = win;
    log("desk drag layer opened");
    const shell = this.shell;
    const page = win.webContents;
    // Over everything, the Desks' full screens too; never under the pointer.
    win.setAlwaysOnTop(true, "pop-up-menu");
    win.setIgnoreMouseEvents(true);
    // Without its process turned into another kind first: that would take the
    // Dock icon away for a moment, every time (Electron's own warning).
    if (this.os === "macos") win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    // It is about:blank and stays so.
    page.on("will-navigate", (e, url) => {
      e.preventDefault();
      log("refused drag layer navigation:", redact(url));
    });
    page.on("will-redirect", (e) => e.preventDefault());
    // What drew it goes (a reload, signing out, a crash): so does it.
    const main = shell.page;
    const end = () => {
      if (!win.isDestroyed()) win.close();
    };
    const away = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
      if (details.isMainFrame && !details.isSameDocument) end();
    };
    if (main && !main.isDestroyed()) {
      main.on("did-start-navigation", away);
      main.on("render-process-gone", end);
      main.once("destroyed", end);
      win.once("closed", () => {
        if (main.isDestroyed()) return;
        main.off("did-start-navigation", away);
        main.off("render-process-gone", end);
        main.off("destroyed", end);
      });
      // The main page's size: a tab in it is the size it was in the page.
      page.setZoomFactor(main.getZoomFactor());
    }
    win.once("closed", () => {
      if (this.win === win) this.win = null;
      this.last = null;
    });
  }

  /** `deskDrag`: up over the display the pointer is on, never taking the
   *  keyboard; or away. */
  drag(action: DeskDragAction): void {
    const w = this.win;
    if (!w || w.isDestroyed()) return;
    if (action === "hide") {
      w.hide();
      this.last = null;
      return;
    }
    const main = this.shell.page;
    if (main && !main.isDestroyed() && this.page) this.page.setZoomFactor(main.getZoomFactor());
    const at = this.last ?? screen.getCursorScreenPoint();
    const display = layerDisplay(at, screen.getAllDisplays().map((d) => d.bounds));
    if (display && !sameBounds(w.getBounds(), display)) w.setBounds(display);
    if (!w.isVisible()) w.showInactive();
  }

  /** `deskPointer`: what is under a pointer event's `screenX` / `screenY`,
   *  from the main page. Null before the layer is open. */
  pointer(screenX: number, screenY: number): DeskPointer | null {
    const w = this.win;
    const main = this.shell.page;
    if (!w || w.isDestroyed() || !main || main.isDestroyed()) return null;
    const p = pointerPoints(screenX, screenY);
    this.last = p;
    const display = layerDisplay(p, screen.getAllDisplays().map((d) => d.bounds));
    // On another display than the one it lies over: it goes there.
    if (display && w.isVisible() && !sameBounds(w.getBounds(), display)) w.setBounds(display);
    const rect = w.isVisible() || !display ? w.getContentBounds() : display;
    return pointerAnswer(p, this.dropWindows(), { rect, zoom: w.webContents.getZoomFactor() });
  }

  /** The windows a tab may land on, as they are now: the main window's page
   *  and every Desk the main page draws — those up on screen. */
  private dropWindows(): DropWindow[] {
    const out: DropWindow[] = [];
    const focused = BaseWindow.getFocusedWindow();
    const when = (win: BaseWindow) => (win === focused ? Number.MAX_SAFE_INTEGER : (focusedAt.get(win) ?? 0));
    const up = (win: BaseWindow) => !win.isDestroyed() && win.isVisible() && !win.isMinimized();
    const shell = this.shell;
    const main = shell.window;
    const page = shell.page;
    if (main && page && !page.isDestroyed() && up(main)) {
      // The page is a view in the window, under the phone layout's title bar
      // when there is one (frame.ts).
      const content = main.getContentBounds();
      const view = shell.frame?.pageBounds() ?? { x: 0, y: 0, width: content.width, height: content.height };
      out.push({ id: "main", rect: { x: content.x + view.x, y: content.y + view.y, width: view.width, height: view.height }, zoom: page.getZoomFactor(), focusedAt: when(main) });
    }
    for (const { frame, win } of shell.desk?.drawnWindows() ?? []) {
      if (up(win)) out.push({ id: frame, rect: win.getContentBounds(), zoom: win.webContents.getZoomFactor(), focusedAt: when(win) });
    }
    return out;
  }
}
