// The main-process half of `window.mafoldHost`. Every handler first asks who is
// calling: only the main window's top frame, showing the web origin, is
// answered, and a conversation's own window (chatWindows.ts) for the little it
// was offered. Child windows, subframes, the offline page — dropped silently.

import { copyFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { app, dialog, ipcMain, nativeTheme, screen, shell as electronShell, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from "electron";
import { ownChrome } from "./chrome";

import { saveAppearance } from "./appearance";
import { shareInboxDir, takeShare } from "./shareInbox";
import { RateLimit } from "./limits";
import { log } from "./log";
import { notifyPermission, openNotifySettings, showNotification, testNotification } from "./notify";
import { originOf } from "./policy";
import { readProcessRows } from "./processMetrics";
import { isSavedToken } from "./savedFiles";
import { isSiteDownloadId } from "./siteDownloads";
import type { Shell } from "./shell";
import { showWindowButtons } from "./shellLights";
import { actOnWindow } from "./windowActions";
import { SiteFreezes } from "./siteFreeze";
import { SiteRests } from "./siteRest";
import { searchSuggestions } from "./searchSuggest";
import { clearSiteData } from "./sites";
import { setSiteSignIn } from "./siteSignIn";
import { readAgentName, readAppearance, readAuthorizeUrl, readBrowserRow, readChatChannel, readConvId, readCornerRadius, readDeskAction, readDeskDragAction, readDeskFrame, readDeskOpen, readScreenPoint, readEventName, readGrantId, readImportSites, readLocale, readNotification, readPageRect, readProfileId, readProfileName, readProfilePins, readRunControl, readRunFace, readPlaceSession, readRunId, readSiteProfileId, readSiteFreeze, readSiteSignIn, readTabId, readUnread, readWeChatIds, readWindowAction, readWindowLayout, sameUnread } from "./validate";
import { readSavedCorners, saveWindowCorners } from "./windowCorners";
import {
  DEFAULT_PROFILE,
  IPC,
  type AdoptCheck,
  type AdoptResult,
  type BotRestartResult,
  type BrowserImportResult,
  type SiteFound,
  type SiteLogin,
  type BrowserPasswordsResult,
  type SiteProfileInfo,
  type BrowserNone,
  type BrowserProfile,
  type BrowserSite,
  type BrowserSitesResult,
  type CliInstallResult,
  type CliRollbackCheck,
  type CliUpdateResult,
  type ComputerGrants,
  type DaemonEnableResult,
  type DaemonStatus,
  type DeskPointer,
  type DiagnoseResult,
  type HostShare,
  type HostUpdate,
  type LogError,
  type LogTail,
  type NotifyPermission,
  type OpenFileResult,
  type OAuthResult,
  type PerfLogInfo,
  type ProcessRow,
  type ProcessSample,
  type RuntimeLoginResult,
  type RuntimeLoginStart,
  type WeChatStickersResult,
} from "../shared/desktopHost.generated";
import { openGrant } from "./computerRuns/access";
import type { DaemonManager } from "./daemon/manager";
import { isChannel, isUsername } from "./daemon/model";
import type { Updater } from "./updater";

/** The page's name for one follow: it counts them from 1. */
const isFollowId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;

function fromTopOf(page: WebContents | null, shell: Shell, e: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const frame = e.senderFrame;
  if (!page || page.isDestroyed() || !frame || e.sender !== page) return false;
  // Compare the frame by identity of process + routing id, not object identity.
  const main = page.mainFrame;
  return frame.processId === main.processId && frame.routingId === main.routingId && originOf(frame.url) === shell.cfg.webOrigin;
}

export const fromOurPage = (shell: Shell, e: IpcMainEvent | IpcMainInvokeEvent): boolean => fromTopOf(shell.page, shell, e);

/** The top frame of a conversation's own window, showing the web origin. */
const fromChatWindow = (shell: Shell, e: IpcMainEvent): boolean => !!shell.chats?.owns(e.sender) && fromTopOf(e.sender, shell, e);

/** The top frame of the Desk's own window (deskWindow.ts), showing the web origin. */
const fromDesk = (shell: Shell, e: IpcMainEvent): boolean => !!shell.desk?.owns(e.sender) && fromTopOf(e.sender, shell, e);

export function registerBridge(
  shell: Shell,
  os: "macos" | "windows" | "linux",
  autostart: { get(): boolean; set(on: boolean): void },
  daemon: DaemonManager,
  updater: Updater,
): void {
  const on = (channel: string, fn: (e: IpcMainEvent, ...args: unknown[]) => void) =>
    ipcMain.on(channel, (e, ...args) => {
      if (!fromOurPage(shell, e)) return;
      try {
        fn(e, ...args);
      } catch (err) {
        log(`bridge ${channel} failed:`, err);
      }
    });
  const handle = <T>(channel: string, fn: (...args: unknown[]) => Promise<T> | T, refused: T) =>
    ipcMain.handle(channel, async (e, ...args) => {
      if (!fromOurPage(shell, e)) return refused;
      try {
        return await fn(...args);
      } catch (err) {
        log(`bridge ${channel} failed:`, err);
        return refused;
      }
    });

  // The Desk's window listens for itself (deskWindow.ts): what it hears is
  // its own, never the main page's.
  ipcMain.on(IPC.subscribe, (e, name) => {
    const n = readEventName(name);
    if (!n) return;
    if (fromOurPage(shell, e)) shell.subscribe(n);
    else if (fromDesk(shell, e)) shell.desk?.subscribe(n);
  });
  ipcMain.on(IPC.unsubscribe, (e, name) => {
    const n = readEventName(name);
    if (!n) return;
    if (fromOurPage(shell, e)) shell.unsubscribe(n);
    else if (fromDesk(shell, e)) shell.desk?.unsubscribe(n);
  });

  // `close-tab-key`: ⌘W is the page's open tab's while it has one on screen.
  on(IPC.setCloseTabKey, (_e, tab) => {
    if (typeof tab === "boolean") shell.closeTabKey = tab;
  });
  on(IPC.setUnread, (_e, v) => {
    const u = readUnread(v);
    // The page can send this on every change to its conversation list — a bot
    // streaming a reply is several a second. Only a summary that differs is news.
    if (!u || sameUnread(u, shell.unread)) return;
    shell.unread = u;
    shell.changed();
  });

  on(IPC.notify, (_e, v) => {
    const n = readNotification(v);
    if (n) showNotification(shell, n, os);
  });

  // Whether the system shows them (notify.ts): what the shell has seen, a test
  // notification in its own words (one every two seconds at most), and the
  // system's settings pane for Mafold.
  const tests = new RateLimit(2000);
  handle<NotifyPermission>(IPC.notifyPermission, () => notifyPermission(), "unknown");
  handle<NotifyPermission>(
    IPC.notifyTest,
    () => (tests.allow("test", Date.now()) ? testNotification(shell, os) : notifyPermission()),
    "unknown",
  );
  on(IPC.notifySettings, () => openNotifySettings(shell, os, process.getSystemVersion()));

  handle<HostShare | null>(IPC.shareTake, () => (os === "macos" ? takeShare(shareInboxDir()) : null), null);

  ipcMain.on(IPC.openExternal, (e, url) => {
    if (!fromOurPage(shell, e) && !fromChatWindow(shell, e) && !fromDesk(shell, e)) return;
    if (typeof url === "string" && url.length <= 8192) shell.openExternal(url, "page");
  });

  ipcMain.on(IPC.openChatWindow, (e, conv, dropped, channel, from) => {
    if (!fromOurPage(shell, e) && !fromChatWindow(shell, e)) return;
    const id = readConvId(conv);
    // `from` is a row in the main page: only the main page has one.
    const row = fromOurPage(shell, e) ? (readPageRect(from) ?? undefined) : undefined;
    if (id) shell.chats?.show({ conv: id, channel: readChatChannel(channel) }, dropped === true ? screen.getCursorScreenPoint() : undefined, row);
  });
  ipcMain.on(IPC.closeChatWindow, (e) => {
    if (fromOurPage(shell, e)) shell.chats?.closeAll();
    else if (fromChatWindow(shell, e)) shell.chats?.closeOf(e.sender);
  });
  ipcMain.on(IPC.returnChatWindow, (e) => {
    if (fromChatWindow(shell, e)) void shell.chats?.returnTo(e.sender);
  });
  ipcMain.on(IPC.foldChatWindowTo, (e, conv, rect) => {
    if (!fromOurPage(shell, e)) return;
    const id = readConvId(conv);
    if (id) shell.chats?.foldTo(id, rect === null ? null : readPageRect(rect));
  });

  // The Desk (deskWindow.ts): the main page hands it what a chat opened, and
  // so does the Desk's own page (a tab it opens itself). Closing it: from the
  // main page on signing out, from its own page its red light or last tab.
  ipcMain.on(IPC.openDesk, (e, open) => {
    if (!fromOurPage(shell, e) && !fromDesk(shell, e)) return;
    const o = readDeskOpen(open);
    if (o) shell.desk?.show(o);
    else log("refused desk open: bad shape");
  });
  ipcMain.on(IPC.closeDesk, (e) => {
    if (fromOurPage(shell, e) || fromDesk(shell, e)) shell.desk?.close();
  });
  // The Desks the main page draws (`desk-drawn`, `desk-tabs`): only that page
  // speaks for them — the kept one, or another by its frame name.
  ipcMain.on(IPC.deskControl, (e, action, frame) => {
    if (!fromOurPage(shell, e)) return;
    const a = readDeskAction(action);
    const f = readDeskFrame(frame);
    if (a && f) shell.desk?.control(a, f);
  });
  // A tab held out of its window (`desk-tabs`, deskDrag.ts): the layer it is
  // drawn in, and what is under the pointer.
  on(IPC.deskDrag, (_e, action) => {
    const a = readDeskDragAction(action);
    if (a) shell.deskDrag?.drag(a);
  });
  handle<DeskPointer | null>(
    IPC.deskPointer,
    (x, y) => {
      const p = readScreenPoint(x, y);
      return p ? (shell.deskDrag?.pointer(p.x, p.y) ?? null) : null;
    },
    null,
  );

  // "Open Telegram?" (cap `open-app`, openApp.ts): the person's answer, from
  // the page it was asked of — the main page, or the Desk's own.
  ipcMain.on(IPC.answerOpenApp, (e, id, open, always) => {
    if (!fromOurPage(shell, e) && !fromDesk(shell, e)) return;
    const ask = readGrantId(id);
    if (ask) shell.openApps?.answer(e.sender, ask, open === true, always === true);
  });

  handle<boolean>(
    IPC.siteDataClear,
    async () => {
      // Where they were goes with what they stored.
      await shell.history?.clear(DEFAULT_PROFILE);
      shell.browserProfiles?.historyCleared(DEFAULT_PROFILE);
      return clearSiteData();
    },
    false,
  );

  // Settings ▸ Performance (cap `process-metrics`, processMetrics.ts).
  handle<ProcessRow[]>(IPC.processMetrics, () => readProcessRows(shell), []);
  handle<ProcessSample[]>(IPC.processHistory, () => shell.processes?.history() ?? [], []);

  // The performance log (cap `perf-log`, perfLog.ts): on and off, its size and
  // its folder from the main page; where each window is from its own page.
  on(IPC.perfLogSet, (_e, v) => shell.perfLog?.set(v === true));
  handle<PerfLogInfo | null>(IPC.perfLogInfo, () => shell.perfLog?.info() ?? null, null);
  on(IPC.perfLogShow, () => shell.perfLog?.show());
  ipcMain.on(IPC.perfLogState, (e, v) => {
    if (fromOurPage(shell, e) || fromChatWindow(shell, e) || fromDesk(shell, e)) shell.perfLog?.state(e.sender, v);
  });
  ipcMain.on(IPC.perfLogSend, (e, v) => {
    if (fromOurPage(shell, e) || fromChatWindow(shell, e) || fromDesk(shell, e)) shell.perfLog?.send(e.sender, v);
  });

  // A Download the page handed over (cap `download-files`, savedFiles.ts):
  // the page holds a token for each, never a path.
  const blobPrefix = `blob:${shell.cfg.webOrigin}/`;
  handle<string | null>(
    IPC.downloadsSaved,
    (url) => (typeof url === "string" && url.startsWith(blobPrefix) && url.length < 200 ? (shell.savedFiles?.waitFor(url, 120_000) ?? null) : null),
    null,
  );
  const savedPath = (token: unknown) => (isSavedToken(token) ? (shell.savedFiles?.pathOf(token) ?? null) : null);
  handle<boolean>(IPC.downloadsExists, (token) => savedPath(token) !== null, false);
  handle<boolean>(
    IPC.downloadsShow,
    (token) => {
      const path = savedPath(token);
      if (path) electronShell.showItemInFolder(path);
      return path !== null;
    },
    false,
  );
  handle<boolean>(
    IPC.downloadsSaveAs,
    async (token) => {
      const path = savedPath(token);
      if (!path) return false;
      const to = shell.cfg.test?.saveAs ?? (await pickSaveAs(shell, basename(path)));
      if (!to || to === path) return false;
      await copyFile(path, to);
      return true;
    },
    false,
  );

  // The same file opened in another program (cap `open-files`, openFile.ts).
  handle<OpenFileResult>(
    IPC.downloadsOpen,
    async (token, how) => {
      if (!isSavedToken(token)) return "missing";
      const path = savedPath(token);
      return path ? shell.openFile(path, how === "with" ? "with" : "default", os) : "missing";
    },
    "failed",
  );


  // What an address box completes from (cap `site-history`, siteHistory.ts,
  // searchSuggest.ts), by browser profile.
  on(IPC.historyKeep, (_e, v) => {
    shell.history?.keep(v === true);
    if (v === true) shell.browserProfiles?.bringHistories();
  });
  handle<SiteFound>(
    IPC.historyFind,
    (profile, typed) => {
      const p = readSiteProfileId(profile);
      return p && typeof typed === "string" && typed.length <= 2048 && shell.history ? shell.history.find(p, typed) : { pages: [] };
    },
    { pages: [] },
  );
  handle<string[]>(IPC.historySuggest, (typed) => (typeof typed === "string" && shell.history?.keeping ? searchSuggestions(typed, shell.strings.language) : []), []);
  on(IPC.historyWent, (_e, profile, url) => {
    const p = readSiteProfileId(profile);
    if (p && typeof url === "string") shell.history?.went(p, url);
  });
  handle<void>(
    IPC.historyForget,
    (profile, url, site) => {
      const p = readSiteProfileId(profile);
      if (p && typeof url === "string" && url.length <= 8192) return shell.history?.forget(p, url, site === true);
    },
    undefined,
  );

  // The passwords Mafold's browser keeps (cap `site-logins`, siteLogins/). The
  // page is told names and never a password.
  on(IPC.loginsKeep, (_e, v) => {
    shell.logins?.keep(v === true);
    if (v === true) shell.browserProfiles?.syncPasswords();
  });
  const loginsAt = <T>(fn: (logins: NonNullable<typeof shell.logins>, profile: string, what: string) => T, none: T) => (profile: unknown, what: unknown): T => {
    const p = readSiteProfileId(profile);
    return p && shell.logins && typeof what === "string" && what.length <= 300 ? fn(shell.logins, p, what) : none;
  };
  handle<boolean>(IPC.loginsFill, (offer, login) => typeof offer === "string" && typeof login === "string" && !!shell.logins?.fill(offer, login), false);
  handle<boolean>(IPC.loginsSave, (ask, answer) => typeof ask === "string" && (answer === "save" || answer === "no" || answer === "never") && !!shell.logins?.save(ask, answer), false);
  handle<{ logins: SiteLogin[]; never: string[] }>(IPC.loginsList, (profile) => loginsAt((l, p) => l.list(p), { logins: [], never: [] })(profile, ""), { logins: [], never: [] });
  handle<boolean>(IPC.loginsShow, loginsAt<boolean | Promise<boolean>>((l, p, id) => l.show(p, id), false), false);
  handle<boolean>(IPC.loginsRemove, loginsAt((l, p, id) => l.store.remove(p, id), false), false);
  handle<boolean>(IPC.loginsAllow, loginsAt((l, p, site) => l.allow(p, site), false), false);

  // A site tab's download (cap `site-downloads`, siteDownloads.ts).
  on(IPC.downloadsCancel, (_e, id) => {
    if (isSiteDownloadId(id)) shell.siteDownloads.cancel(id);
  });
  handle<boolean>(IPC.downloadsRetry, (id) => isSiteDownloadId(id) && shell.siteDownloads.retry(id), false);

  // An agent's browser program (browserRuns/): the page answers the shell's
  // asks for tabs, and has the person's Stop, Take over and Hand back. The
  // shell checks each tab it is handed itself (tabs.ts).
  const runs = shell.browserRuns;
  if (runs) {
    on(IPC.browserRunsTab, (_e, ask, tab) => {
      const a = readRunId(ask);
      const t = tab === null ? null : readTabId(tab);
      if (a && (tab === null || t)) runs.answer(a, t);
    });
    on(IPC.browserRunsRow, (_e, ask, row) => {
      const a = readRunId(ask);
      const r = readBrowserRow(row);
      if (a && r) runs.answerRow(a, r);
    });
    on(IPC.browserRunsPlace, (_e, ask, who) => {
      const a = readRunId(ask);
      if (a) runs.answerPlace(a, readPlaceSession(who));
    });
    on(IPC.browserRunsStop, (_e, run) => {
      const r = readRunId(run);
      if (r) runs.stop(r);
    });
    on(IPC.browserRunsControl, (_e, run, to) => {
      const r = readRunId(run);
      const c = readRunControl(to);
      if (r && c) runs.control(r, c);
    });
  }

  // An agent's run in the person's apps (computerRuns/): the shell draws it,
  // and the page says what the agent looks like.
  on(IPC.computerRunsFace, (_e, agent, face) => {
    const a = readAgentName(agent);
    const f = readRunFace(face);
    if (a && f) shell.computerRuns?.face(a, f);
  });

  // Which accounts the sites' tabs are lent (siteSignIn.ts). The main page
  // only: a conversation's own window was never offered it.
  ipcMain.on(IPC.setSiteSignIn, (e, v) => {
    if (!fromOurPage(shell, e)) return;
    const s = readSiteSignIn(v);
    if (s) setSiteSignIn(s);
    else log("refused site sign-in: bad shape");
  });

  // A site tab put away goes still, and back (siteFreeze.ts): only the
  // page's own site tabs, checked like an agent's.
  const freezes = new SiteFreezes(shell);
  shell.siteFreezes = freezes;
  handle<boolean>(
    IPC.siteFreeze,
    (tab, frozen) => {
      const f = readSiteFreeze(tab, frozen);
      return f ? freezes.set(f.tab, f.frozen) : false;
    },
    false,
  );
  // A site tab behind another rests after a while (siteRest.ts).
  const rests = new SiteRests(shell, freezes);
  handle<boolean>(
    IPC.siteRest,
    (tab, unseen) => {
      const r = readSiteFreeze(tab, unseen);
      return r ? rests.set(r.tab, r.frozen) : false;
    },
    false,
  );

  // The stickers WeChat keeps here (wechat/). The page names one by an id the list
  // gave; the person says yes to the list in the shell's own dialog.
  const wechat = shell.wechat;
  if (wechat) {
    handle<WeChatStickersResult>(IPC.wechatStickers, () => wechat.list(), { ok: false, error: "failed" });
    handle<(Uint8Array | null)[]>(
      IPC.wechatThumbs,
      (ids) => {
        const some = readWeChatIds(ids);
        return some ? wechat.thumbs(some) : [];
      },
      [],
    );
    handle<Uint8Array | null>(
      IPC.wechatRead,
      (id) => {
        const one = readWeChatIds([id]);
        return one ? wechat.read(one[0]) : null;
      },
      null,
    );
  }

  // The person's Chrome and Safari logins (browserProfiles/; macOS, where the
  // cap is offered). The page names a profile by an id `list` made and, for
  // an import, the sites; the Keychain and Full Disk Access ask the person in
  // the system's own words, never the page's.
  const browsers = shell.browserProfiles;
  if (os === "macos" && browsers) {
    handle<BrowserProfile[]>(IPC.browsersList, () => browsers.list(), []);
    handle<BrowserNone>(IPC.browsersWhyNone, (b) => (b === "chrome" || b === "safari" ? browsers.whyNone(b) : "failed"), "failed");
    handle<BrowserSitesResult>(
      IPC.browsersSites,
      (id) => {
        const p = readProfileId(id);
        return p ? browsers.sites(p) : { ok: false, error: "failed", detail: "refused" };
      },
      { ok: false, error: "failed" },
    );
    handle<BrowserImportResult>(
      IPC.browsersImport,
      (id, sites) => {
        const p = readProfileId(id);
        const s = readImportSites(sites);
        return p && s ? browsers.import(p, s.sites) : { ok: false, error: "failed", detail: "refused" };
      },
      { ok: false, error: "failed" },
    );
    handle<boolean>(
      IPC.browsersForget,
      (id) => {
        const p = readProfileId(id);
        return p ? browsers.forget(p) : false;
      },
      false,
    );
    on(IPC.browsersFullDiskAccess, () => browsers.openFullDiskAccess());

    // Mafold's own profiles (`site-profiles`): the page names one by an id
    // `profiles.list` gave, a browser profile by one `browsers.list` gave.
    handle<SiteProfileInfo[]>(IPC.profilesList, () => browsers.profileList(), []);
    handle<SiteProfileInfo | null>(
      IPC.profilesCreate,
      (name) => {
        const n = readProfileName(name);
        return n === null ? null : browsers.create(n);
      },
      null,
    );
    handle<boolean>(
      IPC.profilesRename,
      (id, name) => {
        const p = readSiteProfileId(id);
        const n = readProfileName(name);
        return p && n !== null ? browsers.rename(p, n) : false;
      },
      false,
    );
    handle<boolean>(
      IPC.profilesRemove,
      (id) => {
        const p = readSiteProfileId(id);
        return p ? browsers.remove(p) : false;
      },
      false,
    );
    handle<BrowserImportResult>(
      IPC.profilesImport,
      (id, source, sites) => {
        const p = readSiteProfileId(id);
        const src = readProfileId(source);
        const s = readImportSites(sites);
        return p && src && s ? browsers.importInto(p, src, s.sites) : { ok: false, error: "failed", detail: "refused" };
      },
      { ok: false, error: "failed" },
    );
    handle<BrowserPasswordsResult>(
      IPC.profilesPasswords,
      (id, source, on) => {
        const p = readSiteProfileId(id);
        const src = readProfileId(source);
        return p && src ? browsers.passwords(p, src, on === true) : { ok: false, error: "failed" };
      },
      { ok: false, error: "failed" },
    );
    handle<boolean>(
      IPC.profilesUnimport,
      (id, source) => {
        const p = readSiteProfileId(id);
        const src = readProfileId(source);
        return p && src ? browsers.unimport(p, src) : false;
      },
      false,
    );
    handle<boolean>(
      IPC.profilesSetPins,
      (id, pins) => {
        const p = readSiteProfileId(id);
        const list = readProfilePins(pins);
        return p && list ? browsers.setPins(p, list) : false;
      },
      false,
    );
    handle<BrowserSite[]>(
      IPC.profilesSites,
      (id) => {
        const p = readSiteProfileId(id);
        return p ? browsers.profileSites(p) : [];
      },
      [],
    );
  }

  on(IPC.setLocale, (_e, lang, strings) => {
    const l = readLocale(lang, strings);
    if (!l) return;
    shell.strings.setLocale(l.lang, l.strings);
    shell.changed();
  });

  // The window's ground, the tray and the menus follow the page's theme — and
  // so does the next launch's first frame (appearance.ts). The page applies
  // its theme on every load; only a change is written.
  on(IPC.setAppearance, (_e, mode) => {
    const m = readAppearance(mode);
    if (!m || m === nativeTheme.themeSource) return;
    nativeTheme.themeSource = m;
    saveAppearance(app.getPath("userData"), m);
  });

  // The window's lights, drawn by the page (chrome.ts), on macOS and Windows:
  // elsewhere the cap is not offered and these are never sent. The corners'
  // are macOS's (`capsFor`): no window on Windows is cut.
  if (ownChrome(os)) {
    // A conversation's own window draws them too (chatWindows.ts), and the
    // Desk's (deskWindow.ts): its page speaks for that window, and the main
    // window's for the main one.
    const windowFor = (e: IpcMainEvent) =>
      fromOurPage(shell, e) ? shell.window : fromChatWindow(shell, e) ? shell.chats?.windowOf(e.sender) : fromDesk(shell, e) ? shell.desk?.windowOf(e.sender) : null;
    ipcMain.on(IPC.setWindowControls, (e, drawn) => {
      if (typeof drawn !== "boolean") return;
      const w = windowFor(e);
      if (!w || w.isDestroyed()) return;
      if (w === shell.window) shell.frame?.pageDrawsLights(drawn);
      showWindowButtons(w, os, !drawn);
    });
    // `window-titlebar`: which layout the page is in — the shell's title bar
    // shows in the phone one (frame.ts). Sent before `setWindowControls`.
    on(IPC.setWindowLayout, (_e, layout) => {
      const l = readWindowLayout(layout);
      if (l) shell.frame?.setLayout(l);
    });
    // `window-corners`: what the next launch makes (windowCorners.ts). The page
    // says it on every load; only a change is written.
    on(IPC.setWindowCorners, (_e, on, shadow) => {
      if (typeof on !== "boolean") return;
      const dir = app.getPath("userData");
      const next = { on, shadow: shadow === true };
      const was = readSavedCorners(dir);
      if (next.on !== was.on || next.shadow !== was.shadow) saveWindowCorners(dir, next);
    });
    // `window-corner-now`: the main window's corner for now — the page in its
    // tabs asks for Dia's 10 (ops 12-21) and null takes it back to the list's.
    // A conversation's own window keeps its own.
    ipcMain.on(IPC.setWindowCorner, (e, radius) => {
      if (windowFor(e) !== shell.window) return;
      shell.frame?.setCorner(readCornerRadius(radius));
    });
    ipcMain.on(IPC.windowControl, (e, action) => {
      const w = windowFor(e);
      const a = readWindowAction(action);
      if (w && a) actOnWindow(w, a);
    });
  }

  handle<OAuthResult>(
    IPC.oauth,
    async (url, state) => {
      const authorizeUrl = readAuthorizeUrl(url);
      if (!authorizeUrl || typeof state !== "string") return { error: "invalid request" };
      const { accepted, result } = shell.pending.begin(state, Date.now());
      if (accepted && !shell.openExternal(authorizeUrl, "oauth")) {
        shell.pending.deliver(state, { error: "could not open the browser" }, Date.now());
      }
      return result;
    },
    { error: "refused" },
  );

  // The two macOS settings an agent's run in the person's apps needs, for the
  // page that sets this computer up (computerRuns/access.ts).
  handle<ComputerGrants | null>(IPC.computerAccessRead, () => shell.computerRuns?.grants() ?? null, null);
  handle<void>(
    IPC.computerAccessOpen,
    async (which) => {
      if (shell.computerRuns && (which === "accessibility" || which === "screen")) await openGrant(which);
    },
    undefined,
  );

  handle<boolean>(IPC.autostartGet, () => autostart.get(), false);
  handle<boolean>(
    IPC.autostartSet,
    (on) => {
      if (typeof on !== "boolean") return false;
      autostart.set(on);
      return true;
    },
    false,
  );

  // Run bots on this computer (daemon/manager.ts). The page names the account;
  // the shell asks the person natively before changing anything.
  handle<DaemonStatus | null>(IPC.daemonStatus, () => daemon.refresh(), null);
  handle<DaemonEnableResult>(
    IPC.daemonEnable,
    (username, byDefault) => (isUsername(username) ? daemon.enable(username, byDefault === true) : { error: "invalid account" }),
    { error: "refused" },
  );
  handle<{ ok: boolean; error?: string }>(
    IPC.daemonDisable,
    (username) => (isUsername(username) ? daemon.disable(username) : { ok: false, error: "invalid account" }),
    { ok: false, error: "refused" },
  );
  // A bot's handle (`owner:bot`) the page passes; only one configured here is
  // restarted (`DaemonManager.restart`) — and, when the page says who it is
  // signed in as, only that person's.
  handle<BotRestartResult>(
    IPC.daemonRestart,
    (name, username) =>
      isUsername(name) && (username === undefined || isUsername(username))
        ? daemon.restart(name, username)
        : { ok: false, error: "refused" },
    { ok: false, error: "refused" },
  );
  handle<DaemonEnableResult>(
    IPC.daemonRelogin,
    (username) => (isUsername(username) ? daemon.relogin(username) : { error: "invalid account" }),
    { error: "refused" },
  );
  handle<RuntimeLoginStart>(
    IPC.runtimeLogin,
    (runtime) => (typeof runtime === "string" ? daemon.runtimeLogin(runtime) : { error: "refused" }),
    { error: "refused" },
  );
  handle<RuntimeLoginResult>(IPC.runtimeLoginCode, (code) => daemon.runtimeLoginCode(code), { ok: false, error: "refused" });
  handle<void>(IPC.runtimeLoginCancel, () => daemon.runtimeLoginCancel(), undefined);

  // This computer's logs (activity center D4). Like everything here, only the
  // main window's page is answered: a card runs in a frame of its own and
  // never reaches the bridge. `bot` null = the supervisor's log.
  const logSource = (username: unknown, bot: unknown): username is string => isUsername(username) && (bot === null || isUsername(bot));
  handle<LogTail>(
    IPC.daemonLogs,
    (username, bot, lines) => (logSource(username, bot) ? daemon.logs(username, bot as string | null, lines) : { ok: false, error: "refused" }),
    { ok: false, error: "refused" },
  );
  handle<{ ok: true } | { ok: false; error: LogError }>(
    IPC.logsFollow,
    (id, username, bot, lines) =>
      isFollowId(id) && logSource(username, bot) ? daemon.followLogs(id, username, bot as string | null, lines) : { ok: false, error: "refused" },
    { ok: false, error: "refused" },
  );
  on(IPC.logsStop, (_e, id) => {
    if (isFollowId(id)) daemon.stopFollow(id, "closed");
  });
  handle<DiagnoseResult>(IPC.diagnose, () => daemon.diagnose(), { ok: false, error: "refused" });

  // mafold-cli's own updates here (activity center D5). The page passes a
  // boolean or a channel name, nothing else; a rollback asks natively first.
  handle<CliUpdateResult>(IPC.cliCheck, () => daemon.checkUpdate(), { ok: false, error: "refused" });
  handle<CliInstallResult>(IPC.cliInstall, () => daemon.updateCli(), { ok: false, error: "refused" });
  handle<CliUpdateResult>(
    IPC.cliAutoUpdate,
    (on) => (typeof on === "boolean" ? daemon.setAutoUpdate(on) : { ok: false, error: "refused" }),
    { ok: false, error: "refused" },
  );
  handle<CliUpdateResult>(IPC.cliChannel, (channel) => (isChannel(channel) ? daemon.setChannel(channel) : { ok: false, error: "refused" }), {
    ok: false,
    error: "refused",
  });
  handle<CliRollbackCheck>(IPC.cliRollbackCheck, () => daemon.rollbackCheck(), { ok: false, error: "refused" });
  handle<CliInstallResult>(IPC.cliRollback, () => daemon.rollback(), { ok: false, error: "refused" });

  // Handing this computer's bots to Mafold (activity center D6): the page
  // passes nothing; the shell asks natively first.
  handle<AdoptCheck>(IPC.adoptCheck, () => daemon.adoptCheck(), { ok: false, error: "refused" });
  handle<AdoptResult>(IPC.adopt, () => daemon.adopt(), { ok: false, error: "refused" });

  // The shell's own update (updater.ts): where it has got, restart into a ready
  // one, a check — at most one a minute reaches the feed; sooner, the answer
  // is the state as it is — and which release lane it follows.
  const checks = new RateLimit(60_000);
  handle<HostUpdate | null>(IPC.updateState, () => updater.state(), null);
  handle<boolean>(IPC.updateInstall, () => updater.install(), false);
  handle<HostUpdate | null>(IPC.updateCheck, () => (checks.allow("check", Date.now()) ? updater.check() : updater.state()), null);
  on(IPC.updateLane, (_e, lane) => {
    if (lane === "nightly" || lane === "stable") updater.setLane(lane);
  });

  // Expiry of abandoned authorizations, so a forgotten tab's promise settles.
  setInterval(() => shell.pending.sweep(Date.now()), 60_000).unref();
}

/** Where the person wants a copy of `name`, in the system's own save dialog;
 *  null if they cancelled. */
async function pickSaveAs(shell: Shell, name: string): Promise<string | null> {
  const win = shell.window;
  const options = { defaultPath: join(app.getPath("downloads"), name) };
  const r = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options));
  return r.canceled || !r.filePath ? null : r.filePath;
}
