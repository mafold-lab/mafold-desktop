// The Desk in a window of its own (cap `desk-window`, flag desk, ops 12-01:
// 「一个独立的窗口, 类似于open in new window. Everything, 包括photos和videos」):
// what a chat opens — a link, a document, a PDF, a picture or a clip — is a tab
// there, not on a page in the main window.
//
// Like a conversation's own window (chatWindows.ts) it is a BrowserWindow with
// the web app again, same session, its own socket; it knows it is the Desk by
// `desk` (`--mafold-desk`, the preload), and draws the page of tabs filling it
// and nothing else. Its sites are `<webview>`s of its page, so it is the one
// other page that may attach one (security.ts), and a link one of them opens
// comes back to it (shell.ts `openTab`). The main page hands it each thing to
// open (`openDesk`): it is held here until the Desk's page listens
// (`desk-open`), so the first tab doesn't race the window's load.
//
// It has subscriptions of its own, the few `DESK_WINDOW_CAPS` names; the main
// page's (shell.ts) are not its. On macOS it has no title bar: its page draws
// the lights at the head of its strip, the window's own corners as the main
// window's. Closing it closes it — the tabs go with it. One at most.
//
// Drawn (`desk-drawn`, ops 12-01 「我想要秒开」): the same window, but the main
// page opens it — `window.open("about:blank", DESK_FRAME)` — and draws the
// Desk into its document, so nothing loads: no second app, sign-in or socket.
// That document is the main page's to write and has no host of its own
// (`drawnPage`): the main page works its lights (`control`), hears its full
// screen (`desk-window`) and its sites' shortcuts (`desk-command`), and its
// sites' links reach the main page as any other's. It never navigates; when
// the main page does (a reload, signing out), it goes with what drew it.
//
// Kept (ops 12-01「同进程的第二个窗口 这个窗口可以空渲染 然后点击打开图片/文件
// 的时候 进程内进行内容通信」): the main page makes it ahead, out of sight, and
// shows it with its first tab already drawn (`control("show")`). Closing it —
// its lights (`control("hide")`), its close button, ⌘W, Alt+F4 — puts it
// away instead, and the main page empties it: the next open is only showing a
// window. A reload of the main page, signing out and quitting end it.

import { join } from "node:path";
import { app, BrowserWindow, nativeTheme, screen, type BrowserWindowConstructorOptions, type WebContents } from "electron";

import { DESK_SIZE, DESK_WINDOW_FILE, DeskInbox, readDeskWindow, writeDeskWindow } from "./deskWindowPlan";
import { cascadedBounds } from "./chatWindowPlan";
import { capsFor, NATIVE_TRAFFIC_POSITION } from "./chrome";
import { attachContextMenu } from "./contextMenu";
import { log, redact } from "./log";
import { restoreZoom, zoomOnWheel } from "./pageZoom";
import { resourcePath } from "./paths";
import { decideNavigation } from "./policy";
import { guardMainNavigation, PARTITION } from "./security";
import type { Shell } from "./shell";
import { offlinePage, offlineUrl, ground, pageWebPreferences } from "./window";
import { CLEAR, readWindowCorners, windowCut } from "./windowCorners";
import { fit, MIN_SIZE, type Bounds } from "./windowState";
import { DESK_WINDOW_CAPS, IPC, WINDOW_CORNER, type DeskAction, type HostCommand, type HostEventName } from "../shared/desktopHost.generated";

export class DeskWindow {
  private win: BrowserWindow | null = null;
  /** `win` is the drawn one: the main page's to write. */
  private drawn = false;
  /** Ending it for real, not putting it away. */
  private ending = false;
  /** The main page asked to see it before the window it opened was ours. */
  private showOnAdopt = false;
  private readonly file: string;
  /** What its page listens to now: a new document starts from nothing. */
  private readonly subscribed = new Set<HostEventName>();
  private readonly inbox = new DeskInbox();

  constructor(
    private readonly shell: Shell,
    private readonly os: "macos" | "windows" | "linux",
    userData: string,
  ) {
    this.file = join(userData, DESK_WINDOW_FILE);
  }

  get page(): WebContents | null {
    const w = this.win;
    return w && !w.isDestroyed() ? w.webContents : null;
  }

  /** Its own page (`desk-window`): the app again, speaking for itself. */
  owns(contents: WebContents): boolean {
    return !this.drawn && !!this.page && this.page === contents;
  }

  /** The document the main page draws it in (`desk-drawn`): no host of its own. */
  get drawnPage(): WebContents | null {
    return this.drawn ? this.page : null;
  }

  /** The document its sites are `<webview>`s of, either way. */
  hosts(contents: WebContents): boolean {
    return !!this.page && this.page === contents;
  }

  /** The window its page is in, for its lights (bridge.ts). */
  windowOf(contents: WebContents): BrowserWindow | null {
    return this.owns(contents) ? this.win : null;
  }

  isOpen(): boolean {
    return !!this.page;
  }

  /** Something for it — `open` is the main page's `DeskOpen`, as JSON, checked
   *  by bridge.ts — and the window comes up, made if need be. */
  show(open?: string): void {
    if (open) this.inbox.add(open);
    const w = this.win;
    if (w && !w.isDestroyed()) {
      if (w.isMinimized()) w.restore();
      w.show();
      w.focus();
      this.deliver();
      return;
    }
    this.create();
  }

  /** Its red light, its last tab, or signing out (the drawn one: signing out,
   *  the main page going). */
  close(): void {
    const w = this.win;
    if (!w || w.isDestroyed()) return;
    this.ending = true;
    w.close();
  }

  /** Up on screen, as against made and kept out of sight. */
  isShown(): boolean {
    const w = this.win;
    return !!w && !w.isDestroyed() && w.isVisible();
  }

  /** The main page asks for the window it opened (`desk-drawn`): what it
   *  gets, or null while one is open — that one is the Desk. */
  drawnOptions(): BrowserWindowConstructorOptions | null {
    if (this.page) return null;
    return {
      ...this.options(),
      // Made out of sight: the main page brings it up with a tab in it.
      show: false,
      // The main page's session, to write in it; its sites are `<webview>`s
      // of it (security.ts decides which). No preload: it has no host.
      webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: true, webviewTag: true },
    };
  }

  /** The window the main page just opened under `DESK_FRAME`: the Desk. */
  adopt(win: BrowserWindow): void {
    if (this.page) {
      win.destroy();
      return;
    }
    this.drawn = true;
    this.setUp(win);
    // Its lights are the ones the page draws at the head of its strip.
    if (this.os === "macos") win.setWindowButtonVisibility(false);
    const page = win.webContents;
    const shell = this.shell;
    // It is about:blank and stays so; a link pressed in it is a link, as on
    // the main page (a tab, the system's, a download), never a navigation.
    page.on("will-navigate", (e, url) => {
      e.preventDefault();
      const to = decideNavigation(url, shell.cfg, shell.isSubscribed("open-link"));
      if (to === "tab") shell.openTab(url, page);
      else if (to === "external") shell.openExternal(url, "navigate");
      else if (to === "download") page.downloadURL(url);
      else log("refused desk navigation:", redact(url));
    });
    page.on("will-redirect", (e) => e.preventDefault());
    // What drew it goes (a reload, signing out, a crash): so does it.
    const main = shell.page;
    const away = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
      if (details.isMainFrame && !details.isSameDocument) this.close();
    };
    const gone = () => this.close();
    if (main && !main.isDestroyed()) {
      main.on("did-start-navigation", away);
      main.on("render-process-gone", gone);
      main.once("destroyed", gone);
      win.once("closed", () => {
        if (main.isDestroyed()) return;
        main.off("did-start-navigation", away);
        main.off("render-process-gone", gone);
        main.off("destroyed", gone);
      });
    }
    // The main page's size, not one of its own.
    if (main && !main.isDestroyed()) page.setZoomFactor(main.getZoomFactor());
    // Closed by the person, it is put away, and the main page empties it.
    win.on("close", (e) => {
      if (this.ending || shell.quitting) return;
      e.preventDefault();
      if (this.putAway()) shell.emit("desk-window", "hidden");
    });
    if (this.showOnAdopt) this.control("show");
  }

  /** Out of sight, kept for the next open; in full screen (which a hidden
   *  window would leave as an empty Space on macOS) it ends instead. False
   *  when it ended. */
  private putAway(): boolean {
    const w = this.win;
    if (!w || w.isDestroyed()) return false;
    if (w.isFullScreen()) {
      this.close();
      return false;
    }
    w.hide();
    return true;
  }

  /** What the main page asks of the window it draws (`desk-drawn`). */
  control(action: DeskAction): void {
    const w = this.win;
    this.showOnAdopt = action === "show" && !w;
    if (!this.drawn || !w || w.isDestroyed()) return;
    if (action === "show") {
      if (w.isMinimized()) w.restore();
      w.show();
      w.focus();
    } else if (action === "hide") this.putAway();
    else if (action === "close") this.close();
    else if (action === "minimize") w.minimize();
    else if (action === "fullscreen") w.setFullScreen(!w.isFullScreen());
    else if (w.isMaximized()) w.unmaximize();
    else w.maximize();
  }

  /** A shortcut pressed on one of its sites (shell.ts `siteCommand`). */
  command(cmd: string): void {
    if (this.drawn) this.shell.emit("desk-command", cmd as HostCommand);
    else this.emit("command", cmd);
  }

  subscribe(name: HostEventName): void {
    this.subscribed.add(name);
    if (name === "desk-open") this.deliver();
  }

  unsubscribe(name: HostEventName): void {
    this.subscribed.delete(name);
  }

  isSubscribed(name: HostEventName): boolean {
    return this.subscribed.has(name);
  }

  /** Tell its page, if it listens; a moment nobody hears is dropped, as the
   *  main page's are (shell.ts `emit`). `desk-open` waits in the inbox. */
  emit(name: HostEventName, payload?: string): void {
    if (name === "desk-open") {
      if (payload) this.inbox.add(payload);
      this.deliver();
      return;
    }
    const p = this.page;
    if (p && this.subscribed.has(name)) p.send(IPC.event, { name, payload });
  }

  private deliver(): void {
    const p = this.page;
    if (!p || !this.subscribed.has("desk-open")) return;
    for (const payload of this.inbox.take()) p.send(IPC.event, { name: "desk-open", payload });
  }

  private placeFor(): Bounds {
    const known = readDeskWindow(this.file);
    const areas = screen.getAllDisplays().map((d) => d.workArea);
    const there = known ? fit({ bounds: known, maximized: false }, areas, MIN_SIZE) : null;
    if (there) return { x: there.x, y: there.y, width: there.width, height: there.height };
    const main = this.shell.window;
    const from = main && !main.isDestroyed() ? main.getBounds() : screen.getPrimaryDisplay().workArea;
    return cascadedBounds(from, 0, DESK_SIZE, screen.getDisplayMatching(from).workArea);
  }

  private options(): BrowserWindowConstructorOptions {
    const mac = this.os === "macos";
    // Cut as the main window is, when it is (window.ts, chatWindows.ts).
    const cut = mac && readWindowCorners(app.getPath("userData"));
    return {
      ...this.placeFor(),
      minWidth: MIN_SIZE.width,
      minHeight: MIN_SIZE.height,
      title: "Desk",
      backgroundColor: cut ? CLEAR : ground(),
      ...(cut ? { transparent: true, hasShadow: true } : {}),
      autoHideMenuBar: !mac,
      icon: mac ? undefined : resourcePath("icon-256.png"),
      // macOS: no title bar — the page draws the lights at the head of its
      // strip; until it does, the system's sit in the same slot.
      ...(mac ? { titleBarStyle: "hidden" as const, trafficLightPosition: NATIVE_TRAFFIC_POSITION } : {}),
    };
  }

  private create(): void {
    const shell = this.shell;
    const os = capsFor(this.os);
    const prefs = pageWebPreferences(shell, this.os, DESK_WINDOW_CAPS.filter((c) => os.includes(c)));
    const win = new BrowserWindow({
      ...this.options(),
      webPreferences: {
        ...prefs,
        additionalArguments: [...(prefs.additionalArguments ?? []), "--mafold-desk=1"],
      },
    });
    this.drawn = false;
    this.setUp(win);
    const page = win.webContents;

    guardMainNavigation(page, shell, offlineUrl());
    attachContextMenu(page, shell);
    zoomOnWheel(shell, page);
    restoreZoom(shell, page);
    // The app's start, at no conversation: `desk` is what it draws.
    const url = shell.cfg.startUrl;
    // A new document listens from nothing: what it had heard is gone, and
    // what waits in the inbox waits for it.
    page.on("did-navigate", () => this.subscribed.clear());
    page.on("did-fail-load", (_e, code, desc, failed, isMainFrame) => {
      // -3 = ERR_ABORTED: a navigation replaced by another, not a failure.
      if (!isMainFrame || code === -3 || failed.startsWith(offlineUrl())) return;
      log("desk window load failed:", code, desc, redact(failed));
      void page.loadURL(offlinePage(shell, url));
    });
    page.on("render-process-gone", (_e, details) => {
      log("desk window renderer gone:", details.reason);
      if (details.reason === "clean-exit") return;
      setTimeout(() => {
        if (!page.isDestroyed()) page.reload();
      }, 1000);
    });
    void page.loadURL(url);
  }

  /** What either kind of Desk window is: placed where it was left, grounded and
   *  cut as the main window, its full screen told, one at most. */
  private setUp(win: BrowserWindow): void {
    const mac = this.os === "macos";
    const page = win.webContents;
    this.win = win;
    log(this.drawn ? "desk window opened (drawn)" : "desk window opened");
    const cut = mac && readWindowCorners(app.getPath("userData")) ? windowCut() : null;
    if (this.drawn) attachContextMenu(page, this.shell);

    const reground = () => {
      if (win.isDestroyed()) return;
      if (cut) win.contentView.setBackgroundColor(ground());
      else win.setBackgroundColor(ground());
    };
    reground();
    nativeTheme.on("updated", reground);
    if (cut) {
      cut(win, WINDOW_CORNER);
      win.invalidateShadow();
    }
    // Full screen takes the page's lights away, as in the main window.
    if (mac) {
      const windowState = () => {
        if (cut) {
          cut(win, win.isFullScreen() ? 0 : WINDOW_CORNER);
          win.invalidateShadow();
        }
        const state = win.isFullScreen() ? "fullscreen" : "windowed";
        // Drawn: the page's lights go in full screen, the system's come.
        if (this.drawn) win.setWindowButtonVisibility(win.isFullScreen());
        if (this.drawn) this.shell.emit("desk-window", state);
        else if (!page.isDestroyed() && this.subscribed.has("window")) page.send(IPC.event, { name: "window", payload: state });
      };
      win.on("enter-full-screen", windowState);
      win.on("leave-full-screen", windowState);
    }

    let saveTimer: NodeJS.Timeout | null = null;
    const save = () => {
      if (!win.isDestroyed() && !win.isMinimized() && !win.isFullScreen()) writeDeskWindow(this.file, win.getNormalBounds());
    };
    const saveSoon = () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(save, 500);
    };
    win.on("resize", saveSoon);
    win.on("move", saveSoon);
    win.on("close", () => {
      if (saveTimer) clearTimeout(saveTimer);
      save();
    });
    win.once("closed", () => {
      nativeTheme.off("updated", reground);
      if (this.win === win) {
        this.win = null;
        this.drawn = false;
        this.ending = false;
      }
      this.subscribed.clear();
      // What never reached it goes with it: a link isn't kept for a window
      // the person closed.
      this.inbox.take();
    });
  }
}
