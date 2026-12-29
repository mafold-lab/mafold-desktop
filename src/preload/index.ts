// The page-side half of `window.mafoldHost`.
//
// Exposed ONLY when this document is the web origin. The preload runs in the
// main window's top frame (and in child popups, which inherit it): a popup that
// shows a third-party page, the offline page and anything else get nothing.
// The main process checks the caller again on every message (bridge.ts) — this
// is the first lock, not the only one.
//
// Sandboxed preloads cannot require local files; scripts/build.mjs bundles
// this with the shared contract into one file.

import { contextBridge, ipcRenderer } from "electron";

import { keepKeyboard } from "./keyboard";

import {
  BROWSER_RUN_STATES,
  HOST_CAPS,
  IPC,
  isDeskFrame,
  type AdoptCheck,
  type AdoptResult,
  type Appearance,
  type BotRestartResult,
  type BrowserImportResult,
  type ProfilePin,
  type SiteProfileInfo,
  type BrowserKind,
  type BrowserNone,
  type BrowserProfile,
  type WeChatStickersResult,
  type BrowserSite,
  type BrowserSitesResult,
  type CliInstallResult,
  type CliRollbackCheck,
  type CliUpdateResult,
  type DaemonDisableResult,
  type DaemonEnableResult,
  type DaemonStatus,
  type DeskAction,
  type DeskDragAction,
  type DeskEvent,
  type DeskPointer,
  type OpenFileResult,
  type PerfLogInfo,
  type PerfPageState,
  type PerfSend,
  type ProcessRow,
  type ProcessSample,
  type DeskOpen,
  type SiteDownload,
  type SiteLogin,
  type SiteLoginEvent,
  type BrowserPasswordsResult,
  type SiteFound,
  type DiagnoseResult,
  type HostCap,
  type HostCommand,
  type HostEventEnvelope,
  type HostEventName,
  type HostNotification,
  type HostOs,
  type HostShare,
  type HostUpdate,
  type UpdateLane,
  type LogError,
  type LogFrame,
  type LogTail,
  type MafoldHost,
  type NotifyPermission,
  type OAuthResult,
  type OpenAppAsk,
  type PageRect,
  type ProfileLink,
  type RuntimeLoginResult,
  type RuntimeLoginStart,
  type BrowserRunsEvent,
  ComputerGrants,
  ComputerRunFace,
  type ComputerRunsEvent,
  type BrowserRunState,
  type SiteSignIn,
  type UnreadSummary,
  type WindowAction,
  type WindowCorners,
  type WindowLayout,
  type WindowState,
} from "../shared/desktopHost.generated";

const arg = (name: string): string => {
  const prefix = `--mafold-${name}=`;
  return process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length) ?? "";
};

const webOrigin = arg("web-origin");

if (webOrigin && window.location.origin === webOrigin) {
  keepKeyboard();
  const known = new Set<string>(HOST_CAPS);
  const caps = Object.freeze(arg("caps").split(",").filter((c) => known.has(c)) as HostCap[]);
  const listeners = new Map<HostEventName, Set<(payload?: string) => void>>();
  /** `followLogs` names each follow this page starts (the shell tags its frames). */
  let follows = 0;

  ipcRenderer.on(IPC.event, (_e, env: HostEventEnvelope) => {
    const set = listeners.get(env?.name);
    if (!set) return;
    for (const cb of [...set]) {
      try {
        cb(env.payload);
      } catch (err) {
        console.error("[mafoldHost]", err);
      }
    }
  });

  const subscribe = (name: HostEventName, cb: (payload?: string) => void): (() => void) => {
    let set = listeners.get(name);
    if (!set) {
      set = new Set();
      listeners.set(name, set);
    }
    const first = set.size === 0;
    set.add(cb);
    if (first) ipcRenderer.send(IPC.subscribe, name);
    // The shell counts on a page that listens (the update's restart goes to
    // it), so it hears when the last listener goes too; listening again later
    // is a first one again.
    return () => {
      if (set?.delete(cb) && set.size === 0) ipcRenderer.send(IPC.unsubscribe, name);
    };
  };

  const host: MafoldHost = {
    kind: "desktop",
    version: arg("version"),
    os: (arg("os") === "windows" ? "windows" : "macos") as HostOs,
    caps,
    ...(arg("solo-chat") ? { soloChat: arg("solo-chat") } : {}),
    ...(arg("solo-channel") ? { soloChannel: arg("solo-channel") } : {}),
    ...(arg("desk") === "1" ? { desk: true as const } : {}),
    setUnread: (u: UnreadSummary) => ipcRenderer.send(IPC.setUnread, u),
    notify: (n: HostNotification) => ipcRenderer.send(IPC.notify, n),
    openExternal: (url: string) => ipcRenderer.send(IPC.openExternal, url),
    openChatWindow: (convId: string, dropped?: boolean, channel?: string, from?: PageRect) => ipcRenderer.send(IPC.openChatWindow, convId, dropped === true, channel, from),
    closeChatWindow: () => ipcRenderer.send(IPC.closeChatWindow),
    returnChatWindow: () => ipcRenderer.send(IPC.returnChatWindow),
    foldChatWindowTo: (convId: string, rect: PageRect | null) => ipcRenderer.send(IPC.foldChatWindowTo, convId, rect),
    ...(caps.includes("desk-window") || arg("desk") === "1"
      ? {
          openDesk: (open: DeskOpen) => ipcRenderer.send(IPC.openDesk, JSON.stringify(open)),
          closeDesk: () => ipcRenderer.send(IPC.closeDesk),
        }
      : null),
    ...(caps.includes("desk-drawn")
      ? { deskControl: (action: DeskAction, frame?: string) => (frame === undefined ? ipcRenderer.send(IPC.deskControl, action) : ipcRenderer.send(IPC.deskControl, action, frame)) }
      : null),
    ...(caps.includes("desk-tabs")
      ? {
          deskDrag: (action: DeskDragAction) => ipcRenderer.send(IPC.deskDrag, action),
          deskPointer: (screenX: number, screenY: number): Promise<DeskPointer | null> => ipcRenderer.invoke(IPC.deskPointer, screenX, screenY),
        }
      : null),
    ...(caps.includes("open-app")
      ? { answerOpenApp: (id: string, open: boolean, always: boolean) => ipcRenderer.send(IPC.answerOpenApp, id, open === true, always === true) }
      : null),
    clearSiteData: (): Promise<boolean> => ipcRenderer.invoke(IPC.siteDataClear),
    ...(caps.includes("browser-runs")
      ? {
          browserRuns: {
            tab: (ask: string, tab: number | null) => ipcRenderer.send(IPC.browserRunsTab, ask, tab),
            row: (ask: string, row: unknown) => ipcRenderer.send(IPC.browserRunsRow, ask, row),
            place: (ask: string, who: unknown) => ipcRenderer.send(IPC.browserRunsPlace, ask, who),
            stop: (run: string) => ipcRenderer.send(IPC.browserRunsStop, run),
            control: (run: string, to: "you" | "agent") => ipcRenderer.send(IPC.browserRunsControl, run, to),
          },
        }
      : null),
    ...(caps.includes("computer-runs") ? { computerRuns: { face: (agent: string, face: ComputerRunFace) => ipcRenderer.send(IPC.computerRunsFace, agent, face) } } : null),
    ...(caps.includes("computer-access")
      ? {
          computerAccess: {
            read: (): Promise<ComputerGrants | null> => ipcRenderer.invoke(IPC.computerAccessRead),
            open: (which: keyof ComputerGrants): Promise<void> => ipcRenderer.invoke(IPC.computerAccessOpen, which),
          },
        }
      : null),
    ...(caps.includes("site-freeze")
      ? { freezeSite: (tab: number, frozen: boolean): Promise<boolean> => ipcRenderer.invoke(IPC.siteFreeze, tab, frozen) }
      : null),
    ...(caps.includes("site-rest")
      ? { restSite: (tab: number, unseen: boolean): Promise<boolean> => ipcRenderer.invoke(IPC.siteRest, tab, unseen) }
      : null),
    ...(caps.includes("process-metrics")
      ? {
          processMetrics: (): Promise<ProcessRow[]> => ipcRenderer.invoke(IPC.processMetrics),
          processHistory: (): Promise<ProcessSample[]> => ipcRenderer.invoke(IPC.processHistory),
        }
      : null),
    ...(caps.includes("perf-log")
      ? {
          perfLog: {
            set: (on: boolean) => ipcRenderer.send(IPC.perfLogSet, on === true),
            state: (st: PerfPageState) => ipcRenderer.send(IPC.perfLogState, st),
            send: (t: PerfSend) => ipcRenderer.send(IPC.perfLogSend, t),
            info: (): Promise<PerfLogInfo | null> => ipcRenderer.invoke(IPC.perfLogInfo),
            show: () => ipcRenderer.send(IPC.perfLogShow),
          },
        }
      : null),
    ...(caps.includes("site-signin") ? { setSiteSignIn: (s: SiteSignIn) => ipcRenderer.send(IPC.setSiteSignIn, s) } : null),
    ...(caps.includes("download-files")
      ? {
          downloads: {
            saved: (blobUrl: string): Promise<string | null> => ipcRenderer.invoke(IPC.downloadsSaved, blobUrl),
            exists: (token: string): Promise<boolean> => ipcRenderer.invoke(IPC.downloadsExists, token),
            show: (token: string): Promise<boolean> => ipcRenderer.invoke(IPC.downloadsShow, token),
            saveAs: (token: string): Promise<boolean> => ipcRenderer.invoke(IPC.downloadsSaveAs, token),
            ...(caps.includes("open-files")
              ? { open: (token: string, how?: "default" | "with"): Promise<OpenFileResult> => ipcRenderer.invoke(IPC.downloadsOpen, token, how === "with" ? "with" : "default") }
              : null),
            ...(caps.includes("site-downloads")
              ? {
                  cancel: (id: string) => ipcRenderer.send(IPC.downloadsCancel, id),
                  retry: (id: string): Promise<boolean> => ipcRenderer.invoke(IPC.downloadsRetry, id),
                }
              : null),
          },
        }
      : null),
    ...(caps.includes("wechat-stickers")
      ? {
          wechat: {
            stickers: (): Promise<WeChatStickersResult> => ipcRenderer.invoke(IPC.wechatStickers),
            thumbs: (ids: string[]): Promise<(Uint8Array | null)[]> => ipcRenderer.invoke(IPC.wechatThumbs, ids),
            read: (id: string): Promise<Uint8Array | null> => ipcRenderer.invoke(IPC.wechatRead, id),
          },
        }
      : null),
    ...(caps.includes("browser-profiles")
      ? {
          browsers: {
            list: (): Promise<BrowserProfile[]> => ipcRenderer.invoke(IPC.browsersList),
            whyNone: (browser: BrowserKind): Promise<BrowserNone> => ipcRenderer.invoke(IPC.browsersWhyNone, browser),
            sites: (id: string): Promise<BrowserSitesResult> => ipcRenderer.invoke(IPC.browsersSites, id),
            import: (id: string, sites?: string[]): Promise<BrowserImportResult> =>
              sites === undefined ? ipcRenderer.invoke(IPC.browsersImport, id) : ipcRenderer.invoke(IPC.browsersImport, id, sites),
            forget: (id: string): Promise<boolean> => ipcRenderer.invoke(IPC.browsersForget, id),
            openFullDiskAccess: () => ipcRenderer.send(IPC.browsersFullDiskAccess),
          },
        }
      : null),
    ...(caps.includes("site-profiles")
      ? {
          profiles: {
            list: (): Promise<SiteProfileInfo[]> => ipcRenderer.invoke(IPC.profilesList),
            create: (name: string): Promise<SiteProfileInfo | null> => ipcRenderer.invoke(IPC.profilesCreate, name),
            rename: (id: string, name: string): Promise<boolean> => ipcRenderer.invoke(IPC.profilesRename, id, name),
            remove: (id: string): Promise<boolean> => ipcRenderer.invoke(IPC.profilesRemove, id),
            import: (id: string, source: string, sites?: string[]): Promise<BrowserImportResult> =>
              sites === undefined ? ipcRenderer.invoke(IPC.profilesImport, id, source) : ipcRenderer.invoke(IPC.profilesImport, id, source, sites),
            unimport: (id: string, source: string): Promise<boolean> => ipcRenderer.invoke(IPC.profilesUnimport, id, source),
            ...(caps.includes("site-logins")
              ? { passwords: (id: string, source: string, on: boolean): Promise<BrowserPasswordsResult> => ipcRenderer.invoke(IPC.profilesPasswords, id, source, on === true) }
              : null),
            setPins: (id: string, pins: ProfilePin[]): Promise<boolean> => ipcRenderer.invoke(IPC.profilesSetPins, id, pins),
            sites: (id: string): Promise<BrowserSite[]> => ipcRenderer.invoke(IPC.profilesSites, id),
          },
        }
      : null),
    ...(caps.includes("site-logins")
      ? {
          logins: {
            keep: (on: boolean) => ipcRenderer.send(IPC.loginsKeep, on === true),
            fill: (offer: string, login: string): Promise<boolean> => ipcRenderer.invoke(IPC.loginsFill, offer, login),
            save: (ask: string, answer: "save" | "no" | "never"): Promise<boolean> => ipcRenderer.invoke(IPC.loginsSave, ask, answer),
            list: (profile: string): Promise<{ logins: SiteLogin[]; never: string[] }> => ipcRenderer.invoke(IPC.loginsList, profile),
            show: (profile: string, login: string): Promise<boolean> => ipcRenderer.invoke(IPC.loginsShow, profile, login),
            remove: (profile: string, login: string): Promise<boolean> => ipcRenderer.invoke(IPC.loginsRemove, profile, login),
            allow: (profile: string, site: string): Promise<boolean> => ipcRenderer.invoke(IPC.loginsAllow, profile, site),
          },
        }
      : null),
    ...(caps.includes("site-history")
      ? {
          history: {
            keep: (on: boolean) => ipcRenderer.send(IPC.historyKeep, on === true),
            find: (profile: string, typed: string): Promise<SiteFound> => ipcRenderer.invoke(IPC.historyFind, profile, typed),
            suggest: (typed: string): Promise<string[]> => ipcRenderer.invoke(IPC.historySuggest, typed),
            went: (profile: string, url: string) => ipcRenderer.send(IPC.historyWent, profile, url),
            forget: (profile: string, url: string, site?: boolean): Promise<void> => ipcRenderer.invoke(IPC.historyForget, profile, url, site === true),
          },
        }
      : null),
    takeShare: (): Promise<HostShare | null> => ipcRenderer.invoke(IPC.shareTake),
    oauth: (authorizeUrl: string, state: string): Promise<OAuthResult> => ipcRenderer.invoke(IPC.oauth, authorizeUrl, state),
    setLocale: (lang: string, strings: Record<string, string>) => ipcRenderer.send(IPC.setLocale, lang, strings),
    setAppearance: (mode: Appearance) => ipcRenderer.send(IPC.setAppearance, mode),
    on: ((name: HostEventName, cb: (payload?: string) => void) => {
      if (name === "navigate" || name === "open-link" || name === "open-incognito-link" || name === "chat-window-fold") return subscribe(name, (p) => typeof p === "string" && cb(p));
      if (name === "chat-windows") return subscribe(name, (p) => typeof p === "string" && (cb as unknown as (ids: string[]) => void)(p ? p.split(",") : []));
      if (name === "open-profile-link") {
        return subscribe(name, (p) => {
          if (typeof p !== "string") return;
          try {
            const l = JSON.parse(p) as { profile?: unknown; url?: unknown };
            if (typeof l.profile === "string" && typeof l.url === "string") (cb as unknown as (l: ProfileLink) => void)({ profile: l.profile, url: l.url });
          } catch {
            /* a malformed frame is dropped */
          }
        });
      }
      if (name === "site-login") {
        return subscribe(name, (p) => {
          if (typeof p !== "string") return;
          try {
            (cb as unknown as (e: SiteLoginEvent) => void)(JSON.parse(p) as SiteLoginEvent);
          } catch {
            /* a malformed frame is dropped */
          }
        });
      }
      if (name === "site-download") {
        return subscribe(name, (p) => {
          if (typeof p !== "string") return;
          try {
            (cb as unknown as (d: SiteDownload) => void)(JSON.parse(p) as SiteDownload);
          } catch {
            /* a malformed frame is dropped */
          }
        });
      }
      if (name === "desk-open") {
        return subscribe(name, (p) => {
          if (typeof p !== "string") return;
          try {
            (cb as unknown as (o: DeskOpen) => void)(JSON.parse(p) as DeskOpen);
          } catch {
            /* a malformed frame is dropped */
          }
        });
      }
      if (name === "open-app") {
        return subscribe(name, (p) => {
          if (typeof p !== "string") return;
          try {
            const a = JSON.parse(p) as { id?: unknown; app?: unknown; origin?: unknown; desk?: unknown; frame?: unknown };
            if (typeof a.id === "string" && typeof a.app === "string" && typeof a.origin === "string") {
              (cb as unknown as (a: OpenAppAsk) => void)({
                id: a.id,
                app: a.app,
                origin: a.origin,
                ...(a.desk === true ? { desk: true as const } : {}),
                ...(a.desk === true && typeof a.frame === "string" && isDeskFrame(a.frame) ? { frame: a.frame } : {}),
              });
            }
          } catch {
            /* a malformed frame is dropped */
          }
        });
      }
      // `browser-runs`: an agent's run asks for a tab, says how it stands, or
      // closes a tab, as JSON; passed on in the shape the contract says.
      if (name === "browser-runs") {
        return subscribe(name, (p) => {
          if (typeof p !== "string") return;
          try {
            const e = JSON.parse(p) as Record<string, unknown>;
            const str = (v: unknown) => typeof v === "string";
            const deliver = cb as unknown as (e: BrowserRunsEvent) => void;
            if (e.kind === "open" && str(e.ask) && str(e.run) && str(e.agent) && str(e.profile) && str(e.url)) {
              deliver({ kind: "open", ask: e.ask as string, run: e.run as string, agent: e.agent as string, profile: e.profile as string, url: e.url as string, ...(str(e.stack) ? { stack: e.stack as string } : {}) });
            } else if (e.kind === "state" && str(e.run) && str(e.agent) && str(e.profile) && (BROWSER_RUN_STATES as readonly unknown[]).includes(e.state) && Array.isArray(e.tabs)) {
              const tabs = e.tabs.filter((t): t is number => typeof t === "number");
              deliver({ kind: "state", run: e.run as string, agent: e.agent as string, profile: e.profile as string, state: e.state as BrowserRunState, ...(str(e.why) ? { why: e.why as string } : {}), tabs });
            } else if (e.kind === "close" && str(e.run) && typeof e.tab === "number") deliver({ kind: "close", run: e.run as string, tab: e.tab });
            else if (e.kind === "row" && str(e.ask) && str(e.run) && str(e.agent)) {
              const close = Array.isArray(e.close) ? { close: e.close.filter((id): id is string => typeof id === "string") } : null;
              deliver({ kind: "row", ask: e.ask as string, run: e.run as string, agent: e.agent as string, ...close });
            } else if (e.kind === "resume" && str(e.ask) && str(e.run) && str(e.agent) && str(e.profile) && str(e.tab)) {
              deliver({ kind: "resume", ask: e.ask as string, run: e.run as string, agent: e.agent as string, profile: e.profile as string, tab: e.tab as string });
            } else if (e.kind === "place" && str(e.ask) && str(e.run) && str(e.agent) && str(e.place)) {
              deliver({ kind: "place", ask: e.ask as string, run: e.run as string, agent: e.agent as string, place: e.place as string });
            }
          } catch {
            /* a malformed frame is dropped */
          }
        });
      }
      // `computer-runs`: how an agent's run in the person's apps stands, as JSON.
      if (name === "computer-runs") {
        return subscribe(name, (p) => {
          if (typeof p !== "string") return;
          try {
            const e = JSON.parse(p) as Record<string, unknown>;
            if (typeof e.run !== "string" || typeof e.agent !== "string" || typeof e.app !== "string" || !(BROWSER_RUN_STATES as readonly unknown[]).includes(e.state)) return;
            (cb as unknown as (e: ComputerRunsEvent) => void)({ run: e.run, agent: e.agent, app: e.app, state: e.state as BrowserRunState, ...(typeof e.why === "string" ? { why: e.why } : {}) });
          } catch {
            /* a malformed frame is dropped */
          }
        });
      }
      // `desk-tabs`: one drawn Desk's state or shortcut, as JSON.
      if (name === "desk-event") {
        return subscribe(name, (p) => {
          if (typeof p !== "string") return;
          try {
            const e = JSON.parse(p) as { frame?: unknown; state?: unknown; command?: unknown };
            if (typeof e.frame !== "string" || !isDeskFrame(e.frame)) return;
            const deliver = cb as unknown as (e: DeskEvent) => void;
            if (e.state === "hidden" || e.state === "fullscreen" || e.state === "windowed") deliver({ frame: e.frame, state: e.state });
            else if (typeof e.command === "string") deliver({ frame: e.frame, command: e.command as HostCommand });
          } catch {
            /* a malformed frame is dropped */
          }
        });
      }
      if (name === "command" || name === "desk-command") return subscribe(name, (p) => typeof p === "string" && (cb as (c: HostCommand) => void)(p as HostCommand));
      if (name === "resume" || name === "share") return subscribe(name, () => (cb as () => void)());
      if (name === "daemon") {
        return subscribe(name, (p) => {
          if (typeof p !== "string") return;
          try {
            (cb as unknown as (s: DaemonStatus) => void)(JSON.parse(p) as DaemonStatus);
          } catch {
            /* a malformed frame is dropped */
          }
        });
      }
      if (name === "window" || name === "desk-window") {
        return subscribe(name, (p) => (cb as unknown as (s: WindowState) => void)(p === "hidden" ? { fullscreen: false, hidden: true } : { fullscreen: p === "fullscreen", ...(p === "maximized" ? { square: true, maximized: true } : p === "snapped" ? { square: true } : null) }));
      }
      if (name === "notify-permission") {
        return subscribe(name, (p) => {
          if (p === "allowed" || p === "blocked" || p === "unknown") (cb as unknown as (s: NotifyPermission) => void)(p);
        });
      }
      if (name === "update") {
        const deliver = cb as unknown as (u: HostUpdate) => void;
        // The shell answers a subscription with the state now (updater.ts), but
        // only the page's first is sent to it: a later listener asks for the
        // state itself, and only it hears the answer — unless an event reached
        // it first, which is at least as new.
        const later = (listeners.get(name)?.size ?? 0) > 0;
        let live = true;
        let heard = false;
        const off = subscribe(name, (p) => {
          if (typeof p !== "string") return;
          let u: HostUpdate;
          try {
            u = JSON.parse(p) as HostUpdate;
          } catch {
            return; // a malformed frame is dropped
          }
          heard = true;
          deliver(u);
        });
        if (later) {
          ipcRenderer
            .invoke(IPC.updateState)
            .then((u: HostUpdate | null) => {
              if (live && !heard && u) deliver(u);
            })
            .catch((err) => console.error("[mafoldHost]", err));
        }
        return () => {
          live = false;
          off();
        };
      }
      return () => {};
    }) as MafoldHost["on"],
    setWindowControls: (drawn: boolean) => ipcRenderer.send(IPC.setWindowControls, drawn === true),
    windowControl: (action: WindowAction) => ipcRenderer.send(IPC.windowControl, action),
    setWindowLayout: (layout: WindowLayout) => ipcRenderer.send(IPC.setWindowLayout, layout),
    setWindowCorners: (on: boolean, shadow?: boolean) => ipcRenderer.send(IPC.setWindowCorners, on, shadow === true),
    setCloseTabKey: (on: boolean) => ipcRenderer.send(IPC.setCloseTabKey, on),
    setWindowCorner: (radius: number | WindowCorners | null) => ipcRenderer.send(IPC.setWindowCorner, radius),
    daemon: {
      status: (): Promise<DaemonStatus> => ipcRenderer.invoke(IPC.daemonStatus),
      enable: (username: string, opts?: { byDefault?: boolean }): Promise<DaemonEnableResult> => ipcRenderer.invoke(IPC.daemonEnable, username, opts?.byDefault === true),
      disable: (username: string): Promise<DaemonDisableResult> => ipcRenderer.invoke(IPC.daemonDisable, username),
      restart: (name: string, username?: string): Promise<BotRestartResult> =>
        username === undefined ? ipcRenderer.invoke(IPC.daemonRestart, name) : ipcRenderer.invoke(IPC.daemonRestart, name, username),
      relogin: (username: string): Promise<DaemonEnableResult> => ipcRenderer.invoke(IPC.daemonRelogin, username),
      runtimeLogin: (runtime: string): Promise<RuntimeLoginStart> => ipcRenderer.invoke(IPC.runtimeLogin, runtime),
      runtimeLoginCode: (code: string): Promise<RuntimeLoginResult> => ipcRenderer.invoke(IPC.runtimeLoginCode, code),
      runtimeLoginCancel: async (): Promise<void> => {
        await ipcRenderer.invoke(IPC.runtimeLoginCancel);
      },
      logs: (username: string, bot: string | null, lines: number): Promise<LogTail> => ipcRenderer.invoke(IPC.daemonLogs, username, bot, lines),
      followLogs: (username: string, bot: string | null, lines: number, cb: (f: LogFrame) => void): (() => void) => {
        // Listening before asking: the first frame can't arrive unheard.
        const id = ++follows;
        let live = true;
        const done = (f: LogFrame) => {
          live = false;
          off();
          cb(f);
        };
        const off = subscribe("logs", (p) => {
          if (!live || typeof p !== "string") return;
          let f: { id?: unknown } & LogFrame;
          try {
            f = JSON.parse(p) as { id?: unknown } & LogFrame;
          } catch {
            return; // a malformed frame is dropped
          }
          if (f?.id !== id) return;
          const { id: _id, ...frame } = f;
          if (frame.end) done(frame);
          else cb(frame);
        });
        ipcRenderer
          .invoke(IPC.logsFollow, id, username, bot, lines)
          .then((r: { ok: boolean; error?: LogError }) => {
            if (live && !r?.ok) done({ end: r?.error ?? "failed" });
          })
          .catch(() => {
            if (live) done({ end: "failed" });
          });
        return () => {
          if (!live) return;
          live = false;
          off();
          ipcRenderer.send(IPC.logsStop, id);
        };
      },
      diagnose: (): Promise<DiagnoseResult> => ipcRenderer.invoke(IPC.diagnose),
      checkUpdate: (): Promise<CliUpdateResult> => ipcRenderer.invoke(IPC.cliCheck),
      updateCli: (): Promise<CliInstallResult> => ipcRenderer.invoke(IPC.cliInstall),
      setAutoUpdate: (on: boolean): Promise<CliUpdateResult> => ipcRenderer.invoke(IPC.cliAutoUpdate, on),
      setChannel: (channel: "stable" | "dev"): Promise<CliUpdateResult> => ipcRenderer.invoke(IPC.cliChannel, channel),
      rollbackCheck: (): Promise<CliRollbackCheck> => ipcRenderer.invoke(IPC.cliRollbackCheck),
      rollback: (): Promise<CliInstallResult> => ipcRenderer.invoke(IPC.cliRollback),
      adoptCheck: (): Promise<AdoptCheck> => ipcRenderer.invoke(IPC.adoptCheck),
      adopt: (): Promise<AdoptResult> => ipcRenderer.invoke(IPC.adopt),
    },
    autostart: {
      get: (): Promise<boolean> => ipcRenderer.invoke(IPC.autostartGet),
      set: async (on: boolean): Promise<void> => {
        await ipcRenderer.invoke(IPC.autostartSet, on);
      },
    },
    notifications: {
      permission: (): Promise<NotifyPermission> => ipcRenderer.invoke(IPC.notifyPermission),
      test: (): Promise<NotifyPermission> => ipcRenderer.invoke(IPC.notifyTest),
      openSettings: () => ipcRenderer.send(IPC.notifySettings),
    },
    update: {
      state: (): Promise<HostUpdate> => ipcRenderer.invoke(IPC.updateState),
      install: (): Promise<boolean> => ipcRenderer.invoke(IPC.updateInstall),
      check: (): Promise<HostUpdate> => ipcRenderer.invoke(IPC.updateCheck),
      setLane: (lane: UpdateLane) => ipcRenderer.send(IPC.updateLane, lane),
    },
  };

  contextBridge.exposeInMainWorld("mafoldHost", host);
}
