// Mafold desktop — the main process.
//
// One window showing the live web app; the shell around it adds what a browser
// tab cannot: a dock/taskbar badge and a tray, OS notifications, native menus,
// `mafold://` links, sign-in in the system browser, opening at login, and its
// own updates. The page reaches all of it through `window.mafoldHost`
// (src/preload, contract in client-shared/desktopHost.ts).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { app, safeStorage, dialog, Menu, nativeTheme, powerMonitor } from "electron";

import { readSavedAppearance } from "./appearance";
import { launchedAtLogin, makeAutostart } from "./autostart";
import { registerBridge } from "./bridge";
import { BrowserProfiles } from "./browserProfiles";
import { WeChatStickers } from "./wechat";
import { ChatWindows } from "./chatWindows";
import { leaveOut } from "./chrome";
import { DeskDragLayer } from "./deskDrag";
import { DeskWindow } from "./deskWindow";
import { APP_ID, resolveConfig } from "./config";
import { attachContextMenu } from "./contextMenu";
import { OpenApps } from "./openApp";
import { PerfLog } from "./perfLog";
import { SiteHistory } from "./siteHistory";
import { SiteLogins } from "./siteLogins";
import { LoginStore } from "./siteLogins/store";
import { ProcessSampler } from "./processMetrics";
import { coverBounds, coverUp } from "./cover";
import { cliPaths } from "./daemon/cli";
import { KeptOff } from "./daemon/keptOff";
import { confirmText, DaemonManager } from "./daemon/manager";
import { cliEnv } from "./daemon/shellEnv";
import { deepLinkInArgv, parseDeepLink } from "./deeplink";
import { Strings, type StringTable } from "./i18n";
import { initLog, log } from "./log";
import { buildMenu } from "./menu";
import { initNotifications, notificationsShown, notifyPermission, saw, updateNoticesPosted } from "./notify";
import { resourcePath, staticPath } from "./paths";
import { noteRelaunch, noteVersion, relaunchUrl, takeRelaunch } from "./relaunch";
import { enablePasskeys, guardAllContents, guardSession } from "./security";
import { enableShareExtension } from "./shareExtension";
import { Shell } from "./shell";
import { closeTabOnKey, guardSites } from "./sites";
import { SavedFiles } from "./savedFiles";
import { BrowserRuns, browserRunsConfirm } from "./browserRuns";
import { ComputerRuns, computerRunsConfirm } from "./computerRuns";
import { loadDesktops } from "./computerRuns/desktops";
import { loadHands } from "./computerRuns/hands";
import { createTray, refreshTray, trayLabels, trayPress } from "./tray";
import { initUpdater } from "./updater";
import { createMainWindow, saveWindowState } from "./window";
import { loader, versionWith } from "../loader/handle";
import { DEEP_LINK_SCHEME, type HostEventName } from "../shared/desktopHost.generated";

const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
const cfg = resolveConfig(process.env, app.isPackaged);
if (cfg.test?.userData) app.setPath("userData", cfg.test.userData);
if (os === "windows") app.setAppUserModelId(APP_ID);

// A window closed to the tray (or minimised) stops painting — its page is told
// it is hidden, like a background tab — but keeps its timers at their pace:
// the socket's heartbeat and watchdog run on them, and a hidden Mafold still
// receives messages and notifies about them. Without these Chromium aligns a
// hidden page's timers to a second, then after five minutes to a minute, and
// lowers its process priority. (window.ts leaves background throttling on.)
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-features", "IntensiveWakeUpThrottling");
app.commandLine.appendSwitch("disable-renderer-backgrounding");

// Every sandboxed frame of a page — each `{% html %}` card, a file opened in
// the viewer (mafold-web HtmlFrame) — gets a renderer of its own. Chromium's
// default puts all of one site's sandboxed frames in ONE process, which lives
// while any card is on screen and keeps what a closed page grew to: tplog's
// 21.5 MB html deck left it at 6.8 GB after the deck was gone (11-30). Its
// own process ends with its frame, and the memory goes back to the system.
// (One more process per card on screen: ops 11-30 picked this.)
app.commandLine.appendSwitch("enable-features", "IsolateSandboxedIframes:grouping/per-document");

let shell: Shell | null = null;
const early: string[] = [];

function openDeepLink(raw: string): void {
  if (!shell) {
    early.push(raw);
    return;
  }
  const link = parseDeepLink(raw);
  if (!link) {
    log("ignored deep link");
    return;
  }
  if (link.kind === "app") {
    shell.showWindow();
    shell.emit("navigate", link.hash);
    return;
  }
  if (link.kind === "share") {
    shell.showWindow();
    shell.emit("share");
    return;
  }
  // An OAuth result from the system browser. Only a state we registered counts.
  if (shell.pending.deliver(link.state, { code: link.code, error: link.error }, Date.now())) shell.showWindow();
}

// macOS delivers links as an event — possibly before `ready`, so it is wired
// at load time and early links wait in `early`.
app.on("open-url", (e, url) => {
  e.preventDefault();
  openDeepLink(url);
});

if (!app.requestSingleInstanceLock()) {
  // Another Mafold is running; it receives our argv (and any link in it).
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
    const link = deepLinkInArgv(argv);
    if (link) openDeepLink(link);
    else shell?.showWindow();
  });

  app.on("before-quit", () => {
    if (shell) shell.quitting = true;
  });
  // Closing the window is not quitting (the tray keeps Mafold reachable).
  app.on("window-all-closed", () => {});
  // macOS: clicking the dock icon brings the window back.
  app.on("activate", () => shell?.showWindow());

  void app.whenReady().then(() => {
    initLog(app.getPath("logs"));
    const table = JSON.parse(readFileSync(staticPath("strings.json"), "utf8")) as StringTable;
    // The binary's version, and the `desktop.js@` revision running over it.
    const s = new Shell(cfg, new Strings(table, app.getLocale()), versionWith(app.getVersion(), loader()?.rev ?? 0));
    log(`start ${s.version} (${os}) ${app.isPackaged ? "packaged" : "unpackaged"}`);

    // Only a packaged app claims `mafold://`. An unpackaged run would register
    // the bare Electron binary as the system-wide handler.
    if (app.isPackaged && !app.isDefaultProtocolClient(DEEP_LINK_SCHEME)) app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME);

    enablePasskeys(s, os);
    guardAllContents(s);
    guardSession(s);
    // Where the sites' tabs go (cap `site-history`): nothing until the page
    // turns it on.
    s.history = new SiteHistory(join(app.getPath("userData"), "site-history.db"));
    // The sites' passwords (cap `site-logins`): nothing until the page turns it on.
    s.logins = new SiteLogins(
      s,
      new LoginStore(join(app.getPath("userData"), "site-logins"), {
        ready: () => safeStorage.isEncryptionAvailable(),
        seal: (text) => safeStorage.encryptString(text),
        open: (sealed) => safeStorage.decryptString(sealed),
      }),
    );
    guardSites(s);
    // The Mac's Chrome and Safari logins (cap `browser-profiles`): the
    // sessions of those brought in before are guarded here, before the page
    // can show one.
    if (os === "macos") s.browserProfiles = new BrowserProfiles(s);
    // The stickers WeChat keeps here (cap `wechat-stickers`): nothing is looked at
    // until the page asks and the person says yes.
    if (os !== "linux") s.wechat = WeChatStickers.on(s, os);
    // An agent's browser program, run here (cap `browser-runs`): its door is
    // open while the page listens — the page shows the agents' tabs — and
    // every run stops when it stops, or the app quits.
    s.browserRuns = new BrowserRuns(s, { home: cliPaths(cfg, os).home, data: app.getPath("userData"), windows: os === "windows", confirm: browserRunsConfirm(s) });
    // An agent's program in the person's own apps (cap `computer-runs`): only
    // in a binary that came with its driver, and with what tells the person's
    // hands from the agent's, so an older one running this JavaScript
    // (`desktop.js@`) doesn't offer it.
    const cua = cfg.test?.cua ?? resourcePath("bin", `${process.platform}-${process.arch}`, "cua-driver");
    const hands = os !== "windows" && existsSync(cua) ? loadHands(cfg.test?.hands) : null;
    if (hands) s.computerRuns = new ComputerRuns(s, { home: cliPaths(cfg, os).home, data: app.getPath("userData"), exe: cua, hands, desktops: loadDesktops(cfg.test), confirm: computerRunsConfirm(s) });
    else {
      leaveOut("computer-runs");
      leaveOut("computer-access");
    }
    s.onSubscribe((name) => {
      if (name === "browser-runs") s.browserRuns?.listen();
      if (name === "computer-runs") s.computerRuns?.listen();
    });
    s.onUnsubscribe((name) => {
      if (name === "browser-runs") s.browserRuns?.unlisten();
      if (name === "computer-runs") s.computerRuns?.unlisten();
    });
    app.on("before-quit", () => {
      s.browserRuns?.unlisten();
      s.computerRuns?.unlisten(true);
    });
    // A site on a tab asking to open another program (cap `open-app`).
    s.openApps = new OpenApps(s);
    // Settings ▸ Performance (cap `process-metrics`): sampled from launch.
    s.processes = new ProcessSampler(s);
    const userData = app.getPath("userData");
    // The performance log (cap `perf-log`): on from launch once the page has
    // turned it on, kept on this computer for a week.
    s.perfLog = new PerfLog(s, userData);
    // The files the page handed over to save (cap `download-files`): a
    // Download already done shows where it went, after a restart too.
    s.savedFiles = new SavedFiles(userData);
    // The light / dark picked in the app last time, before there is a window:
    // its ground and the page's first frame open in it (appearance.ts).
    nativeTheme.themeSource = readSavedAppearance(userData);
    // A restart into a new version left a note: open on the conversation (the
    // garden, the moments) it left, not the list (relaunch.ts).
    const back = takeRelaunch(userData, Date.now());
    if (back) log("back where", back.from || "the last version", "left off");
    const { win, page } = createMainWindow(s, { startHidden: launchedAtLogin(os), os, url: relaunchUrl(cfg, back?.hash ?? null) });
    attachContextMenu(page, s);
    closeTabOnKey(page, () => s.closeTabKey, () => s.emit("command", "close-tab"));
    const chats = new ChatWindows(s, os, userData);
    s.chats = chats;
    // The Desk's own window, when the page first hands it something.
    const desk = new DeskWindow(s, os, userData);
    s.desk = desk;
    // Where a tab held out of its window is drawn, once the page opens it.
    const deskDrag = new DeskDragLayer(s, os);
    s.deskDrag = deskDrag;
    // They come back with Mafold, once there is a window to come back beside:
    // opened at login into the tray, not before the person opens it.
    if (win.isVisible()) chats.restore();
    else win.once("show", () => chats.restore());

    let menuKey = "";
    const redrawMenu = () => {
      const key = `${s.strings.language}|${s.updateReady}`;
      if (key === menuKey) return;
      menuKey = key;
      Menu.setApplicationMenu(buildMenu(s, os));
    };
    redrawMenu();
    createTray(s, os);
    // Rebuilding a native menu and redrawing the menu-bar item is not free,
    // and changes can arrive in bursts (unread while several bots stream, a
    // language switch); one redraw per quarter second carries them all.
    let redraw: NodeJS.Timeout | null = null;
    s.onChange(() => {
      redraw ??= setTimeout(() => {
        redraw = null;
        redrawMenu();
        refreshTray(s, os);
      }, 250);
    });

    // Run bots on this computer. Confirmations use the build's own strings
    // (`frozen`): the page — and any card running in it — must not be able to
    // choose what this dialog says.
    const daemon = new DaemonManager({
      paths: cliPaths(cfg, os),
      env: () => cliEnv(os),
      confirm: async (ask) => {
        if (cfg.test?.confirm) return cfg.test.confirm === "yes";
        const text = confirmText(ask, (k, vars) => s.strings.frozen(k, vars));
        s.showWindow();
        const r = await dialog.showMessageBox(win, {
          type: "question",
          message: text.message,
          detail: text.detail,
          buttons: [text.ok, s.strings.frozen("desktop.daemon.cancel")],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        });
        return r.response === 0;
      },
      keptOff: new KeptOff(join(app.getPath("userData"), "bots-off.json")),
      emit: (status) => s.emit("daemon", JSON.stringify(status)),
      openExternal: (url) => s.openExternal(url, "runtime-login"),
      emitLogs: (frame) => s.emit("logs", JSON.stringify(frame)),
      // The diagnostics file goes where the person picks, in the system's own
      // dialog: the page can ask for one, never choose where it lands.
      saveAs: async (name) => {
        if (cfg.test?.saveAs) return cfg.test.saveAs;
        s.showWindow();
        const r = await dialog.showSaveDialog(win, {
          defaultPath: join(app.getPath("downloads"), name),
          filters: [{ name: "JSON", extensions: ["json"] }],
        });
        return r.canceled || !r.filePath ? null : r.filePath;
      },
    });
    s.onSubscribe((name) => {
      if (name === "daemon") void daemon.refresh();
    });
    // A followed log stops once nobody can see it: the window closed (to the
    // tray), or the page stopped listening — it went, reloaded, or is done.
    // `close`, not `hide`: macOS says `hide` for a window merely covered.
    win.on("close", () => daemon.stopFollow(null, "closed"));
    s.onUnsubscribe((name) => {
      if (name === "logs") daemon.stopFollow(null, "closed");
    });
    // While the page is listening and someone can see it, keep the picture
    // fresh (a bot started elsewhere, the cli updated itself, …).
    setInterval(() => {
      if (s.isSubscribed("daemon") && win.isVisible()) void daemon.refresh();
    }, 30_000).unref();
    app.on("before-quit", () => daemon.dispose());

    initNotifications(s, userData, os);
    const from = noteVersion(userData, s.version);
    if (from) log("updated from", from);
    const updater = initUpdater(s, os, {
      updatedFrom: from,
      // On the way out to the new version: the window's place (on macOS the
      // window is closed before `before-quit` could save it), then where the
      // page is — only its hash, and only one the web app writes.
      beforeInstall: () => {
        saveWindowState(win);
        chats.keepForNextLaunch();
        if (!page.isDestroyed()) noteRelaunch(userData, page.getURL(), s.version, cfg, Date.now());
      },
    });
    registerBridge(s, os, makeAutostart(os), daemon, updater);
    if (os === "macos" && app.isPackaged && app.isInApplicationsFolder()) {
      void enableShareExtension(userData, join(process.resourcesPath, "..", "PlugIns", "MafoldShare.appex"));
    }

    const resume = () => s.emit("resume");
    powerMonitor.on("resume", resume);
    powerMonitor.on("unlock-screen", resume);

    shell = s;
    // Up: this revision of the shell's JavaScript is one to keep (src/loader).
    loader()?.started();
    const first = deepLinkInArgv(process.argv);
    if (first) early.push(first);
    for (const raw of early.splice(0)) openDeepLink(raw);

    // e2e hooks: unpackaged runs started by the test suite only.
    if (!app.isPackaged && process.env.MAFOLD_DESKTOP_TEST === "1") {
      (globalThis as Record<string, unknown>).__mafoldTest = {
        deepLink: (url: string) => openDeepLink(url),
        trayLabels: () => trayLabels(),
        trayPress: (label: string) => trayPress(label),
        unread: () => s.unread,
        notificationsShown: () => notificationsShown(),
        notifyPermission: () => notifyPermission(),
        // What a refused / shown notification records, without a notification
        // server under xvfb to refuse or show one.
        sawNotifyPermission: (p: "allowed" | "blocked" | "unknown") => saw(s, p),
        pendingAuth: () => s.pending.size,
        // 主窗口开始加载另一份文档、当前这页可能要走了(shell.ts leavingDocument):
        // document.spec 等壳看见了再发深链,不靠猜时间。
        pageLeaving: () => s.pageLeaving,
        // What the shell believes the page listens to, and one event through it.
        subscribed: (name: HostEventName) => s.isSubscribed(name),
        emit: (name: HostEventName, payload?: string) => s.emit(name, payload),
        language: () => s.strings.language,
        // One of electron-updater's events, as the feed would send it (there is
        // no feed unpackaged); the restart it allows is written to externalLog.
        updateEvent: (name: string, info?: unknown) => updater.feed(name, info),
        updateReady: () => s.updateReady,
        // How many times the shell decided to post "a new version is ready",
        // and a click on it — xvfb has no notification server to show or click one.
        updateNotices: () => updateNoticesPosted(),
        updateNoticeClick: () => updater.askRestart("notice"),
        // 开窗时盖在上面的加载画面(cover.ts):还在不在、盖在哪。
        coverUp: () => coverUp(),
        coverBounds: () => coverBounds(),
        // What's under the page: a cut Windows window has no colour of its own to read.
        ground: () => s.frame?.under ?? null,
        // The window's frame (frame.ts): the phone layout's title bar up or not
        // (macOS), where the page is in the window, the window's minimum, where
        // the system's lights are.
        frame: () => {
          const w = s.window;
          if (!w || w.isDestroyed() || !s.frame) return null;
          return {
            bar: s.frame.shown,
            page: s.frame.pageBounds(),
            min: w.getMinimumSize(),
            lights: process.platform === "darwin" ? w.getWindowButtonPosition() : null,
            corners: s.frame.corners,
          };
        },
        // The main window's page — a view in the window, not the window (window.ts).
        page: () => s.page,
        // The conversations in windows of their own (chatWindows.ts).
        chatWindows: () => chats.ids(),
        // …and how round each is cut (0: the system's corners).
        chatWindowCorners: () => chats.corners(),
        openChatWindow: (conv: string, at?: { x: number; y: number }) => chats.show({ conv }, at),
        // The Desk's window (deskWindow.ts): open or not, and what its page listens to.
        deskOpen: () => desk.isOpen(),
        deskShown: () => desk.isShown(),
        deskPage: () => desk.page,
        deskDrawn: () => desk.drawnPage,
        deskSubscribed: (name: HostEventName) => desk.isSubscribed(name),
        // `desk-tabs`: every Desk the main page draws, by frame name, and one's
        // document; the drag layer's document, and whether it is up.
        deskFrames: () => desk.drawnWindows().map((d) => d.frame),
        deskDrawnOf: (frame: string) => desk.drawnOf(frame),
        deskDragPage: () => deskDrag.page,
        deskDragShown: () => deskDrag.isShown(),
      };
    }
  });
}
