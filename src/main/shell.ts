// The one object every part of the main process shares: configuration, the
// strings, the main window, what the page has subscribed to, and the unread
// summary the badge and tray draw. Kept in one place so the modules around it
// (window, tray, menu, bridge, …) don't import each other in circles.

import { appendFileSync } from "node:fs";
import { shell as electronShell, webContents as electronWebContents, type BaseWindow, type WebContents } from "electron";

import type { BrowserProfiles } from "./browserProfiles";
import type { WeChatStickers } from "./wechat";
import type { BrowserRuns } from "./browserRuns";
import type { ComputerRuns } from "./computerRuns";
import type { SiteFreezes } from "./siteFreeze";
import type { ChatWindows } from "./chatWindows";
import type { DeskDragLayer } from "./deskDrag";
import type { DeskWindow } from "./deskWindow";
import type { OpenApps } from "./openApp";
import { openSavedFile } from "./openFile";
import type { Os } from "./chrome";
import type { SavedFiles } from "./savedFiles";
import type { ShellConfig } from "./config";
import type { Strings } from "./i18n";
import type { WindowFrame } from "./frame";
import { RateLimit, RecentActs } from "./limits";
import { log, redact } from "./log";
import { PendingAuth } from "./oauth";
import { appLinkScheme, isExternalUrl } from "./policy";
import { SiteDownloads } from "./siteDownloads";
import { siteSessionOf } from "./siteSessions";
import type { SiteHistory } from "./siteHistory";
import type { SiteLogins } from "./siteLogins";
import type { PerfLog } from "./perfLog";
import type { ProcessSampler } from "./processMetrics";
import { IPC, SITE_INCOGNITO_PARTITION, type HostEventEnvelope, type HostEventName, type OpenFileResult, type ProfileLink, type UnreadSummary } from "../shared/desktopHost.generated";

export class Shell {
  window: BaseWindow | null = null;
  /** The main window's page: a view in it, not the window itself (window.ts). */
  page: WebContents | null = null;
  /** Where the page sits in the window; on macOS the phone layout's title bar (frame.ts). */
  frame: WindowFrame | null = null;
  /** The conversations in windows of their own (chatWindows.ts). */
  chats: ChatWindows | null = null;
  /** The Desk's own window (deskWindow.ts). */
  desk: DeskWindow | null = null;
  /** Where a tab held out of its window is drawn (deskDrag.ts). */
  deskDrag: DeskDragLayer | null = null;
  /** Agents' browser programs and their tabs (browserRuns/). */
  browserRuns: BrowserRuns | null = null;
  /** Agents' programs in the person's own apps (computerRuns/); null where
   *  the app came without its driver. */
  computerRuns: ComputerRuns | null = null;
  /** The site tabs held still (siteFreeze.ts). */
  siteFreezes: SiteFreezes | null = null;
  /** Sites on tabs asking to open another program (openApp.ts). */
  openApps: OpenApps | null = null;
  /** The app's processes, sampled from launch (processMetrics.ts). */
  processes: ProcessSampler | null = null;
  /** The performance log kept on this computer (perfLog.ts). */
  perfLog: PerfLog | null = null;
  /** The person's Chrome and Safari profiles brought in (browserProfiles/);
   *  macOS only. */
  browserProfiles: BrowserProfiles | null = null;
  /** The stickers WeChat keeps here (wechat/; macOS and Windows). */
  wechat: WeChatStickers | null = null;
  /** The files the page handed over to save, by token (savedFiles.ts). */
  savedFiles: SavedFiles | null = null;
  /** Where the sites' tabs have been, by browser profile (siteHistory.ts). */
  history: SiteHistory | null = null;
  /** The passwords the sites' tabs are offered (siteLogins/). */
  logins: SiteLogins | null = null;
  /** What the sites' tabs are downloading, told to the page (siteDownloads.ts). */
  readonly siteDownloads = new SiteDownloads(this);
  quitting = false;
  updateReady = false;
  /** The page stopped answering (window.ts): it cannot take the update's restart. */
  pageHung = false;
  unread: UnreadSummary = { total: 0, top: [] };
  readonly pending = new PendingAuth();
  /** The sites on tabs the person just touched: a site may open a tab or a
   *  popup only then, as in a browser (sites.ts, security.ts). */
  readonly siteActs = new RecentActs<WebContents>(5000);
  /** The sites on tabs the person just opened — typed, tapped in Mafold,
   *  back, reload: as they land they may ask to open another program (t.me
   *  sends itself to `tg:`), never a tab or a popup (openApp.ts). */
  readonly siteLoads = new RecentActs<WebContents>(5000);
  private externalLimit = new RateLimit(1000);
  /** ⌘W in the main window closes the page's open tab (`close-tab-key`). */
  closeTabKey = false;
  private subscribed = new Set<HostEventName>();
  private queuedNavigate: string | null = null;
  private leaving = false;
  private listeners = new Set<() => void>();

  constructor(
    readonly cfg: ShellConfig,
    readonly strings: Strings,
    readonly version: string,
  ) {}

  /** Something the tray / menu / badge draw changed. */
  onChange(fn: () => void): void {
    this.listeners.add(fn);
  }

  changed(): void {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch (e) {
        log("change listener failed:", e);
      }
    }
  }

  showWindow(): void {
    const w = this.window;
    if (!w || w.isDestroyed()) return;
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
    this.focusPage();
  }

  /** A BaseWindow does not hand the keyboard to its page by itself (window.ts).
   *  A site on a tab that had it gets it back: it is in the page, and focusing
   *  the page would take the keyboard away from it. */
  focusPage(): void {
    const had = electronWebContents.getFocusedWebContents();
    if (had && !had.isDestroyed() && had.getType() === "webview") had.focus();
    else if (this.page && !this.page.isDestroyed()) this.page.focus();
  }

  private subscribeHooks = new Set<(name: HostEventName) => void>();

  /** Run `fn` whenever the page starts listening to an event. */
  onSubscribe(fn: (name: HostEventName) => void): void {
    this.subscribeHooks.add(fn);
  }

  isSubscribed(name: HostEventName): boolean {
    return this.subscribed.has(name);
  }

  /** The page asked to hear `name`; deliver anything that was waiting for it. */
  subscribe(name: HostEventName): void {
    this.subscribed.add(name);
    for (const fn of this.subscribeHooks) fn(name);
    if (name === "navigate") this.deliverHeldNavigate();
  }

  /** The page's last listener for `name` went away: it is no longer told, and
   *  no longer counted on (updater.ts — the update's restart goes back to the
   *  shell). A `navigate` from now on waits for the next listener, as before
   *  the first. */
  unsubscribe(name: HostEventName): void {
    if (this.subscribed.delete(name)) this.unsubscribed(name);
  }

  private unsubscribeHooks = new Set<(name: HostEventName) => void>();

  /** Run `fn` whenever the page stops listening to an event — its last
   *  listener went, or the page itself did. */
  onUnsubscribe(fn: (name: HostEventName) => void): void {
    this.unsubscribeHooks.add(fn);
  }

  private unsubscribed(name: HostEventName): void {
    for (const fn of this.unsubscribeHooks) {
      try {
        fn(name);
      } catch (e) {
        log("unsubscribe hook failed:", e);
      }
    }
  }

  /** Another document is loading in the main window and may replace the page
   *  (`leavingDocument`): an event sent to it now may leave with it. */
  get pageLeaving(): boolean {
    return this.leaving;
  }

  private deliverHeldNavigate(): void {
    if (!this.queuedNavigate || !this.subscribed.has("navigate")) return;
    const hash = this.queuedNavigate;
    this.queuedNavigate = null;
    this.send({ name: "navigate", payload: hash });
  }

  /** A new document in the main window: its subscriptions start from nothing. */
  resetSubscriptions(): void {
    const had = [...this.subscribed];
    this.subscribed.clear();
    this.closeTabKey = false;
    this.leaving = false;
    for (const name of had) this.unsubscribed(name);
  }

  /** The main window started loading another document. Until it is known
   *  whether one replaces the page (`resetSubscriptions`) or not (`stayed`), a
   *  `navigate` is held rather than handed to a page that may be on its way out. */
  leavingDocument(): void {
    this.leaving = true;
  }

  /** That navigation ended without replacing the page — a download, a link
   *  handed to the browser or refused: the page is still here, still listening. */
  stayed(): void {
    if (!this.leaving) return;
    this.leaving = false;
    this.deliverHeldNavigate();
  }

  /**
   * Tell the page. A `navigate` that arrives before the page listens (a deep
   * link that launched the app), or while it may be leaving, is held — only the
   * latest one, since a person clicking two links wants the second. Commands
   * and resumes are moments, not state: if nobody listens they are dropped
   * rather than replayed late.
   */
  emit(name: HostEventName, payload?: string): void {
    if (!this.subscribed.has(name) || (name === "navigate" && this.leaving)) {
      if (name === "navigate" && payload) this.queuedNavigate = payload;
      return;
    }
    this.send({ name, payload });
  }

  private send(env: HostEventEnvelope): void {
    const p = this.page;
    if (!p || p.isDestroyed()) return;
    p.send(IPC.event, env);
  }

  /** A link for a tab of the app page. The tabs are in the main window, so a
   *  link from a conversation's own window brings that one up, a link from an
   *  incognito tab stays incognito, and one from a browser profile's tab stays
   *  in that profile. A page that doesn't listen for the profile's links (an
   *  older web) gets it as a plain link: a tab of the sites' own, signed in
   *  nowhere, rather than none. A site on the Desk's own window (deskWindow.ts)
   *  opens its link there, by the same rules; on the Desk the main page draws,
   *  it comes here, and the page sends it to the Desk. */
  openTab(url: string, from: WebContents): void {
    const site = siteSessionOf(from.session);
    const desk = from.getType() === "webview" && from.hostWebContents && this.desk?.owns(from.hostWebContents) ? this.desk : null;
    const to = desk ?? this;
    if (site?.profile && to.isSubscribed("open-profile-link")) {
      const link: ProfileLink = { profile: site.profile, url };
      to.emit("open-profile-link", JSON.stringify(link));
    } else to.emit(site?.partition === SITE_INCOGNITO_PARTITION ? "open-incognito-link" : "open-link", url);
    if (this.chats?.owns(from)) this.showWindow();
  }

  /** A site's shortcut (sites.ts): to the page whose tab it is. */
  siteCommand(from: WebContents, cmd: string): void {
    const host = from.hostWebContents;
    if (host && this.desk?.hosts(host)) this.desk.command(cmd, host);
    else this.emit("command", cmd);
  }

  /** Open in the system's handler — http(s), mailto, tel only, at most once a
   *  second. Under e2e the URL is written down instead of opened. */
  openExternal(url: string, why: string): boolean {
    if (!isExternalUrl(url)) {
      log("refused external:", why, redact(url));
      return false;
    }
    if (!this.externalLimit.allow("external", Date.now())) {
      log("rate-limited external:", why);
      return false;
    }
    if (this.cfg.test?.externalLog) {
      appendFileSync(this.cfg.test.externalLog, `${why}\t${url}\n`);
      return true;
    }
    void electronShell.openExternal(url).catch((e) => log("openExternal failed:", e));
    return true;
  }

  /** A site's link to another program (openApp.ts), once the person said so
   *  or always lets that site: the system opens it in its program. The same
   *  once-a-second limit as `openExternal`, apart from it — an answer right
   *  after a link isn't the page running away; under e2e written down instead. */
  openAppLink(url: string, why: string): boolean {
    if (!appLinkScheme(url)) {
      log("refused app link:", why, redact(url));
      return false;
    }
    if (!this.externalLimit.allow("app", Date.now())) {
      log("rate-limited app link:", why);
      return false;
    }
    if (this.cfg.test?.externalLog) {
      appendFileSync(this.cfg.test.externalLog, `${why}\t${url}\n`);
      return true;
    }
    void electronShell.openExternal(url).catch((e) => log("open app link failed:", e));
    return true;
  }

  /** A saved Download, opened in another program (openFile.ts, cap
   *  `open-files`): in the one the system picks, or after asking which. The
   *  same once-a-second limit, apart from the others; under e2e written down
   *  instead of opened. */
  async openFile(path: string, how: "default" | "with", os: Os): Promise<OpenFileResult> {
    if (!this.externalLimit.allow("file", Date.now())) {
      log("rate-limited open file");
      return "failed";
    }
    const record = this.cfg.test?.externalLog;
    return openSavedFile(path, how, {
      os,
      window: this.window,
      words: { title: (name) => this.strings.t("desktop.openWith.title", { name }), button: this.strings.t("desktop.openWith.button") },
      record: record ? (line) => appendFileSync(record, `file\t${line}\n`) : undefined,
    });
  }

  /** Open one of the system's own settings panes — a URL the shell built
   *  (notify.ts), never one from the page. Same once-a-second limit; under e2e
   *  written down instead of opened. */
  openSystemSettings(url: string): boolean {
    if (!this.externalLimit.allow("settings", Date.now())) {
      log("rate-limited settings");
      return false;
    }
    if (this.cfg.test?.externalLog) {
      appendFileSync(this.cfg.test.externalLog, `settings\t${url}\n`);
      return true;
    }
    void electronShell.openExternal(url).catch((e) => log("open settings failed:", e));
    return true;
  }
}
