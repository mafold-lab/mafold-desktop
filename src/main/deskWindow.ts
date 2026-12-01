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

import { join } from "node:path";
import { app, BrowserWindow, nativeTheme, screen, type WebContents } from "electron";

import { DESK_SIZE, DESK_WINDOW_FILE, DeskInbox, readDeskWindow, writeDeskWindow } from "./deskWindowPlan";
import { cascadedBounds } from "./chatWindowPlan";
import { capsFor, NATIVE_TRAFFIC_POSITION } from "./chrome";
import { attachContextMenu } from "./contextMenu";
import { log, redact } from "./log";
import { restoreZoom, zoomOnWheel } from "./pageZoom";
import { resourcePath } from "./paths";
import { guardMainNavigation } from "./security";
import type { Shell } from "./shell";
import { offlinePage, offlineUrl, ground, pageWebPreferences } from "./window";
import { CLEAR, readWindowCorners, windowCut } from "./windowCorners";
import { fit, MIN_SIZE, type Bounds } from "./windowState";
import { DESK_WINDOW_CAPS, IPC, WINDOW_CORNER, type HostEventName } from "../shared/desktopHost.generated";

export class DeskWindow {
  private win: BrowserWindow | null = null;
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

  /** Its page, the one that hosts its sites. */
  owns(contents: WebContents): boolean {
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

  /** Its red light, its last tab, or signing out. */
  close(): void {
    const w = this.win;
    if (w && !w.isDestroyed()) w.close();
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

  private create(): void {
    const shell = this.shell;
    const mac = this.os === "macos";
    const os = capsFor(this.os);
    const prefs = pageWebPreferences(shell, this.os, DESK_WINDOW_CAPS.filter((c) => os.includes(c)));
    // Cut as the main window is, when it is (window.ts, chatWindows.ts).
    const cut = mac && readWindowCorners(app.getPath("userData")) ? windowCut() : null;
    const win = new BrowserWindow({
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
      webPreferences: {
        ...prefs,
        additionalArguments: [...(prefs.additionalArguments ?? []), "--mafold-desk=1"],
      },
    });
    const page = win.webContents;
    this.win = win;
    log("desk window opened");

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
        if (!page.isDestroyed() && this.subscribed.has("window")) page.send(IPC.event, { name: "window", payload: win.isFullScreen() ? "fullscreen" : "windowed" });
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
      if (this.win === win) this.win = null;
      this.subscribed.clear();
      // What never reached it goes with it: a link isn't kept for a window
      // the person closed.
      this.inbox.take();
    });

    void page.loadURL(url);
  }
}
