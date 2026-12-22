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
//
// More than one (`desk-tabs`, ops 12-02: a tab dragged out of a window into a
// Desk of its own): the main page opens others the same way under
// `deskFrame(n)` — the same drawn window, but made where the tab was dropped
// (the `left` / `top` it opens them with, kept on a display), up at once, and
// closing one ends it: only the kept one is put away. The page names the one
// it means (`control(action, frame)`), and hears each one's full screen and
// its sites' shortcuts, and the kept one put away, as `desk-event` — beside
// the kept one's old `desk-window` / `desk-command`, for pages from before.

import { join } from "node:path";
import { app, BrowserWindow, nativeTheme, screen, type BrowserWindowConstructorOptions, type WebContents } from "electron";

import { watchFocus } from "./deskDrag";
import { closeTabOnKey } from "./sites";
import { DESK_SIZE, DESK_WINDOW_FILE, DeskInbox, isKeptDesk, placeDesk, readDeskWindow, readOpenFeatures, writeDeskWindow } from "./deskWindowPlan";
import { cascadedBounds } from "./chatWindowPlan";
import { capsFor, NATIVE_TRAFFIC_POSITION, ownChrome } from "./chrome";
import { lightLabels, ShellLights } from "./shellLights";
import { actOnWindow } from "./windowActions";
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
import { DESK_FRAME, DESK_WINDOW_CAPS, IPC, WINDOW_CORNER, type DeskAction, type DeskEvent, type HostCommand, type HostEventName } from "../shared/desktopHost.generated";

export class DeskWindow {
  private win: BrowserWindow | null = null;
  /** `win` is the drawn one: the main page's to write. */
  private drawn = false;
  /** Ending it for real, not putting it away. */
  private ending = false;
  /** The main page asked to see it before the window it opened was ours. */
  private showOnAdopt = false;
  /** `reveal` asked before the window was there. */
  private revealOnAdopt = false;
  private readonly file: string;
  /** What its page listens to now: a new document starts from nothing. */
  private readonly subscribed = new Set<HostEventName>();
  private readonly inbox = new DeskInbox();
  /** The other Desks the main page draws (`desk-tabs`), by frame name. */
  private readonly more = new Map<string, BrowserWindow>();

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

  /** The document the main page draws the kept Desk in (`desk-drawn`): no
   *  host of its own. */
  get drawnPage(): WebContents | null {
    return this.drawn ? this.page : null;
  }

  /** Which Desk the main page draws `contents` is the document of — the kept
   *  one (`DESK_FRAME`) or another (`deskFrame(n)`) — or null. */
  frameOf(contents: WebContents): string | null {
    if (this.drawn && this.page === contents) return DESK_FRAME;
    for (const [frame, w] of this.more) if (!w.isDestroyed() && w.webContents === contents) return frame;
    return null;
  }

  /** A document the main page draws a Desk in, the kept one or another. */
  isDrawn(contents: WebContents): boolean {
    return this.frameOf(contents) !== null;
  }

  /** The document its sites are `<webview>`s of, either way — and every
   *  other Desk the main page draws. */
  hosts(contents: WebContents): boolean {
    return (!!this.page && this.page === contents) || this.isDrawn(contents);
  }

  /** The window its page is in, for its lights (bridge.ts). */
  windowOf(contents: WebContents): BrowserWindow | null {
    return this.owns(contents) ? this.win : null;
  }

  /** Every Desk the main page draws now, by frame name, the kept one first:
   *  what a tab held out of its window may land on (deskDrag.ts). */
  drawnWindows(): { frame: string; win: BrowserWindow }[] {
    const out: { frame: string; win: BrowserWindow }[] = [];
    if (this.drawn && this.win && !this.win.isDestroyed()) out.push({ frame: DESK_FRAME, win: this.win });
    for (const [frame, win] of this.more) if (!win.isDestroyed()) out.push({ frame, win });
    return out;
  }

  /** One drawn Desk's document, by frame name (e2e). */
  drawnOf(frame: string): WebContents | null {
    return this.drawnWindows().find((d) => d.frame === frame)?.win.webContents ?? null;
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

  /** The main page asks for the window it opened under `frame` (`desk-drawn`,
   *  `desk-tabs`): what it gets, or null while one is open under that name —
   *  that one is the Desk. `features`, what it opened it with, places another. */
  drawnOptions(frame: string = DESK_FRAME, features = ""): BrowserWindowConstructorOptions | null {
    if (isKeptDesk(frame)) {
      if (this.page) return null;
      return {
        ...this.options(this.placeFor()),
        // Made out of sight: the main page brings it up with a tab in it.
        show: false,
        webPreferences: DRAWN_PREFERENCES,
      };
    }
    const there = this.more.get(frame);
    if (there && !there.isDestroyed()) return null;
    return {
      ...this.options(this.placeMore(features)),
      // Opened on a drop, the tab in it: up at once.
      show: true,
      webPreferences: DRAWN_PREFERENCES,
    };
  }

  /** The window the main page just opened under `frame`: the kept Desk
   *  (`DESK_FRAME`), or another (`desk-tabs`). */
  adopt(win: BrowserWindow, frame: string = DESK_FRAME): void {
    if (!isKeptDesk(frame)) return this.adoptMore(win, frame);
    if (this.page) {
      win.destroy();
      return;
    }
    this.drawn = true;
    this.setUp(win, DESK_FRAME);
    this.drawnSetUp(win, () => this.close());
    const shell = this.shell;
    // Closed by the person, it is put away, and the main page empties it.
    win.on("close", (e) => {
      if (this.ending || shell.quitting) return;
      e.preventDefault();
      if (this.putAway(win, () => this.close())) {
        shell.emit("desk-window", "hidden");
        this.deskEvent({ frame: DESK_FRAME, state: "hidden" });
      }
    });
    if (this.showOnAdopt) this.control("show");
    else if (this.revealOnAdopt) this.control("reveal");
  }

  /** Another Desk (`desk-tabs`): drawn as the kept one is, but never put away —
   *  closed, it ends, and the main page hears its document go (`pagehide`).
   *  Where it was left isn't kept: the next is opened where a tab is dropped. */
  private adoptMore(win: BrowserWindow, frame: string): void {
    const there = this.more.get(frame);
    if (there && !there.isDestroyed()) {
      win.destroy();
      return;
    }
    this.more.set(frame, win);
    log("desk window opened (drawn):", frame);
    this.dress(win, frame);
    this.drawnSetUp(win, () => {
      if (!win.isDestroyed()) win.close();
    });
    win.once("closed", () => {
      if (this.more.get(frame) === win) this.more.delete(frame);
    });
  }

  /** What every window the main page draws a Desk in is: about:blank for
   *  good, at the main page's size, gone with the main page (`end`). */
  private drawnSetUp(win: BrowserWindow, end: () => void): void {
    // Its lights are the ones the page draws at the head of its strip.
    if (this.os === "macos") win.setWindowButtonVisibility(false);
    const page = win.webContents;
    const shell = this.shell;
    attachContextMenu(page, shell);
    // It is nothing but tabs, so ⌘W is always a tab's.
    closeTabOnKey(page, () => true, () => this.command("close-tab", page));
    // A tab held out of its window lands on the one used last (deskDrag.ts).
    watchFocus(win);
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
    // What drew it goes (a reload, signing out, a crash): so does it. Gone is
    // a new document in the main window (`did-navigate`, the main frame's
    // alone), not one starting: a leaving the shell stops (security.ts, a link
    // handed off) starts one too, and the page that drew it stays (ops 12-05,
    // a checkout that ended the Desk it was opening on).
    const main = shell.page;
    const gone = () => end();
    if (main && !main.isDestroyed()) {
      main.on("did-navigate", gone);
      main.on("render-process-gone", gone);
      main.once("destroyed", gone);
      win.once("closed", () => {
        if (main.isDestroyed()) return;
        main.off("did-navigate", gone);
        main.off("render-process-gone", gone);
        main.off("destroyed", gone);
      });
    }
    // The main page's size, not one of its own.
    if (main && !main.isDestroyed()) page.setZoomFactor(main.getZoomFactor());
  }

  /** Out of sight; in full screen (which a hidden window would leave as an
   *  empty Space on macOS) it ends instead (`end`). False when it ended. */
  private putAway(w: BrowserWindow, end: () => void): boolean {
    if (w.isDestroyed()) return false;
    if (w.isFullScreen()) {
      end();
      return false;
    }
    w.hide();
    return true;
  }

  /** What the main page asks of a window it draws (`desk-drawn`): the kept
   *  one, or another by its frame name (`desk-tabs`). */
  control(action: DeskAction, frame: string = DESK_FRAME): void {
    if (!isKeptDesk(frame)) {
      const w = this.more.get(frame);
      if (w && !w.isDestroyed()) this.act(w, action, () => w.close());
      return;
    }
    const w = this.win;
    this.showOnAdopt = action === "show" && !w;
    this.revealOnAdopt = action === "reveal" && !w;
    if (!this.drawn || !w || w.isDestroyed()) return;
    this.act(w, action, () => this.close());
  }

  /** One of a drawn Desk's lights; `end` is how that one ends. */
  private act(w: BrowserWindow, action: DeskAction, end: () => void): void {
    if (action === "show") {
      if (w.isMinimized()) w.restore();
      w.show();
      w.focus();
    } else if (action === "reveal") {
      // An agent's tab came to it (`browser-runs`): up if it was out of
      // sight, the keyboard left where it is. Minimized, it stays so.
      if (!w.isVisible() && !w.isMinimized()) w.showInactive();
    } else if (action === "hide") this.putAway(w, end);
    else if (action === "close") end();
    else actOnWindow(w, action);
  }

  /** A shortcut pressed on one of its sites (shell.ts `siteCommand`); `host`
   *  is the document whose tab the site is. */
  command(cmd: string, host: WebContents): void {
    const frame = this.frameOf(host);
    if (!frame) return this.emit("command", cmd);
    if (isKeptDesk(frame)) this.shell.emit("desk-command", cmd as HostCommand);
    this.deskEvent({ frame, command: cmd as HostCommand });
  }

  /** One drawn Desk's moment, to the main page (`desk-tabs`). */
  private deskEvent(e: DeskEvent): void {
    this.shell.emit("desk-event", JSON.stringify(e));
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

  /** Another Desk (`desk-tabs`): where the page dropped the tab, as big as
   *  the kept one is (or was left), wholly on a display. */
  private placeMore(features: string): Bounds {
    const kept = this.drawn && this.win && !this.win.isDestroyed() ? this.win.getNormalBounds() : readDeskWindow(this.file);
    const main = this.shell.window;
    const from = main && !main.isDestroyed() ? main.getBounds() : screen.getPrimaryDisplay().workArea;
    const areas = screen.getAllDisplays().map((d) => d.workArea);
    return placeDesk(readOpenFeatures(features), kept ?? DESK_SIZE, areas, from);
  }

  private options(place: Bounds): BrowserWindowConstructorOptions {
    const mac = this.os === "macos";
    // Cut as the main window is, when it is (window.ts, chatWindows.ts).
    const cut = mac && readWindowCorners(app.getPath("userData"));
    return {
      ...place,
      minWidth: MIN_SIZE.width,
      minHeight: MIN_SIZE.height,
      title: "Desk",
      backgroundColor: cut ? CLEAR : ground(),
      ...(cut ? { transparent: true, hasShadow: true } : {}),
      autoHideMenuBar: !mac,
      icon: mac ? undefined : resourcePath("icon-256.png"),
      // macOS: no title bar — the page draws the lights at the head of its
      // strip; until it does, the system's sit in the same slot.
      // Windows: the same, the shell's own until then (shellLights.ts).
      ...(ownChrome(this.os) ? { titleBarStyle: "hidden" as const } : {}),
      ...(mac ? { trafficLightPosition: NATIVE_TRAFFIC_POSITION } : {}),
    };
  }

  private create(): void {
    const shell = this.shell;
    const os = capsFor(this.os);
    const prefs = pageWebPreferences(shell, this.os, DESK_WINDOW_CAPS.filter((c) => os.includes(c)));
    const win = new BrowserWindow({
      ...this.options(this.placeFor()),
      webPreferences: {
        ...prefs,
        additionalArguments: [...(prefs.additionalArguments ?? []), "--mafold-desk=1"],
      },
    });
    this.drawn = false;
    this.setUp(win, null);
    const page = win.webContents;
    if (this.os === "windows") new ShellLights(win, page, lightLabels(shell));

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

  /** What either kind of the one Desk window is (its own page, or the kept
   *  drawn one: `frame`): dressed, and placed where it was left. */
  private setUp(win: BrowserWindow, frame: string | null): void {
    this.win = win;
    log(frame ? "desk window opened (drawn)" : "desk window opened");
    this.dress(win, frame);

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

  /** What every Desk window is: grounded and cut as the main window, its full
   *  screen told — to its own page, or (drawn, `frame`) to the main page. */
  private dress(win: BrowserWindow, frame: string | null): void {
    const mac = this.os === "macos";
    const page = win.webContents;
    const userData = app.getPath("userData");
    const cut = mac && readWindowCorners(userData) ? windowCut(userData, process.getSystemVersion(), this.shell.version) : null;

    const reground = () => {
      if (win.isDestroyed()) return;
      if (cut) win.contentView.setBackgroundColor(ground());
      else win.setBackgroundColor(ground());
    };
    reground();
    nativeTheme.on("updated", reground);
    win.once("closed", () => nativeTheme.off("updated", reground));
    if (cut) {
      cut(win, WINDOW_CORNER);
      win.invalidateShadow();
    }
    // Full screen takes the page's lights away, as in the main window. The
    // lights are macOS's; a drawn Desk's `desk-event` is told everywhere.
    const windowState = () => {
      const full = win.isFullScreen();
      if (cut) {
        cut(win, full ? 0 : WINDOW_CORNER);
        win.invalidateShadow();
      }
      const state = full ? "fullscreen" : "windowed";
      if (frame) {
        // Drawn: the page's lights go in full screen, the system's come.
        if (mac) win.setWindowButtonVisibility(full);
        if (mac && isKeptDesk(frame)) this.shell.emit("desk-window", state);
        this.deskEvent({ frame, state });
      } else if (mac && !page.isDestroyed() && this.subscribed.has("window")) page.send(IPC.event, { name: "window", payload: state });
    };
    win.on("enter-full-screen", windowState);
    win.on("leave-full-screen", windowState);
  }
}

/** A Desk the main page draws (`desk-drawn`, `desk-tabs`): the main page's
 *  session, to write in it; its sites are `<webview>`s of it (security.ts
 *  decides which). No preload: it has no host. */
const DRAWN_PREFERENCES = { partition: PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: true, webviewTag: true };
