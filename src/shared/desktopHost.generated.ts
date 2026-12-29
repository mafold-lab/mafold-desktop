// GENERATED from client-shared/desktopHost.ts — DO NOT EDIT.
// The contract between the Mafold desktop shell (`mafold-desktop/`, Electron)
// and the web app it hosts (`mafold-web`, loaded live from the web origin).
//
// The shell exposes ONE object to the page, `window.mafoldHost`, and the page
// uses it BY CAPABILITY — `host?.caps.includes("notify")` — never by asking
// "am I in Electron". Without a shell the object is absent and every caller
// falls back to what a browser does, the same way the page already checks
// `"PushManager" in window`.
//
// One source, two generated copies (`mafold-web/scripts/sync-shared.mjs`,
// `mafold-desktop/scripts/sync-shared.mjs`): the channel names below are what
// the preload sends and what the main process listens for, so a drift between
// the two sides is a silent no-op — which is exactly why there is only one.
//
// No imports: this file is copied verbatim into both packages.

/** What a given shell build can do. A page checks before it calls. */
export const HOST_CAPS = [
  // `setUnread` drives the dock/taskbar badge and the tray's unread list.
  "badge",
  // `notify` shows an OS notification; a click focuses the window and navigates.
  // A page that sees it never offers Web Push: notifications in the app are the
  // shell's, and Electron has no push service (`pushManager.subscribe` always
  // rejects there).
  "notify",
  // `notify-settings` — `notifications`: whether the system lets the app show
  // notifications as far as the shell has seen, a test notification, and the
  // system's notification settings for the app (where a blocked app is allowed).
  "notify-settings",
  // `on("navigate")` — deep links, notification clicks, tray rows.
  "navigate",
  // `share-inbox` (macOS) — what another app shared to Mafold through the
  // system share menu: `on("share")` says something arrived, `takeShare()`
  // hands it over, once. The share extension drops it in a folder and opens
  // `mafold://share`; the page stages it on the chat the person picks.
  "share-inbox",
  // `on("command")` — the native menu's shortcuts (⌘N, ⌘K, …).
  "commands",
  // `oauth()` — third-party authorization in the system browser, back over `mafold://link`.
  "oauth-external",
  // `openExternal()` — a link opened in the system browser.
  "external-links",
  // `setAppearance()` — the window chrome and tray follow the page's theme.
  "appearance",
  // `setLocale()` — the tray and menu follow the page's language.
  "locale",
  // `autostart` — open the app at login.
  "autostart",
  // `on("resume")` — the machine woke up or the network came back.
  "resume",
  // `daemon` — run bots on this computer: the shell installs mafold-cli and
  // manages its supervisor (see DaemonStatus).
  "daemon",
  // `bot-restart` — `daemon.restart(name)`: restart one bot on this computer
  // (mafold-cli's `restart`), counted once the shell reads its new process back.
  "bot-restart",
  // `mafold-relogin` — `daemon.relogin(username)`: sign a person whose Mafold
  // login here was refused (`mafold_signed_out`) in again, with a device code
  // the page approves; counted once the status no longer says it.
  "mafold-relogin",
  // `runtime-login` — `daemon.runtimeLogin(runtime)` / `runtimeLoginCode(code)`:
  // sign this computer's Claude Code in (mafold-cli's `runtime login`, the same
  // sign-in a bot's `/login` runs); the shell opens the sign-in page.
  "runtime-login",
  // `logs` — `daemon.logs` / `daemon.followLogs` / `daemon.diagnose`: the last
  // lines of the supervisor's log or one of the person's bots' (mafold-cli's
  // `logs`, which finds each), following what gets written, and a diagnostics
  // file (`diagnose`) saved where the person picks in the system's save dialog.
  "logs",
  // `cli-update` — mafold-cli's own version here: `daemon.checkUpdate` /
  // `updateCli` / `setAutoUpdate` / `setChannel` / `rollbackCheck` / `rollback`
  // (mafold-cli's `update` and `rollback`), each counted once this computer's
  // status reads it back. A rollback asks the person first in a native dialog.
  "cli-update",
  // `adopt` — `daemon.adoptCheck` / `daemon.adopt`: hand a computer whose bots
  // another mafold runs (`DaemonStatus.foreign`) to the shell (mafold-cli's
  // `up --adopt`), after the person agrees in a native dialog naming the bots
  // it restarts; counted once this computer's status reads back as the shell's.
  "adopt",
  // `window-controls` (macOS; Windows from ops 12-21) — the window has no title bar; the page draws the
  // close / minimise / zoom lights itself (`setWindowControls`, `windowControl`)
  // where mafold-mac drew them, and hears `on("window")` for full screen (macOS:
  // Windows' full screen reveals nothing of the system's, so there they stay).
  "window-controls",
  // `window-caption` (Windows; ops 12-23) — the window has no
  // title bar: the page keeps the window's top strip
  // (28, down to the top pills; the Desk's has them beside its tabs) for
  // Windows' own three buttons, at every width
  // (`windowControl`), says it draws them (`setWindowControls`; the shell does
  // until then) and hears `on("window")` for square and maximized. In place of
  // `window-controls`, never beside it.
  "window-caption",
  // `window-arrange` (macOS) — the green light does what the system's does:
  // full screen on a click, zoom with ⌥, and the move-and-resize menu on hover
  // (`windowControl` "fullscreen" / "fill" / "center" / "tile-left" / "tile-right").
  // Without it the page's green light is the original zoom and nothing else.
  "window-arrange",
  // `window-titlebar` (macOS, Windows) — in the phone layout the shell draws a title bar
  // of its own above the page (the lights and the window's title) and
  // the page draws no lights: it says which layout it is in (`setWindowLayout`)
  // before it says whether it draws them, and the window goes down to phone
  // width once it has. Without it the page draws its lights at every width.
  "window-titlebar",
  // `window-corners` (macOS) — `setWindowCorners`: whether this person's window
  // follows the chat list's corners (flag `windowCorners`), and whether macOS is
  // told them too, to draw the shadow from (flag `windowCornerShadow`). The
  // shell keeps it for its next launch: a window is made see-through or not,
  // once.
  "window-corners",
  // `window-corner-now` (macOS) — `setWindowCorner`: the main window's corners
  // for now, in a window cut under `window-corners` — one radius up to its
  // `WINDOW_CORNER`, or each corner its own (`WindowCorners`: the window in its
  // tabs is the list's on the left and Dia's 10 on the right), or null for the
  // list's again. A window with no cut keeps the system's. A shell older than
  // 0.1.35 takes a radius only: corners of their own are the list's there.
  "window-corner-now",
  // `site-tabs` — a link opens as a tab on the app page: the page draws the
  // tab and a `<webview>` in `SITE_PARTITION` (the shell refuses any other),
  // and listens to `on("open-link")`, which is what makes links come to it:
  // with nobody listening they go to the system browser, as in a shell without
  // the cap. `clearSiteData` forgets what those sites stored.
  "site-tabs",
  // `site-incognito` — a site tab in `SITE_INCOGNITO_PARTITION`, held in memory.
  // What such a tab opens comes back on `on("open-incognito-link")`. The shell
  // forgets it all when the last contents of that session goes, whoever closed
  // it: the page can't leave anything behind by reloading or dying.
  "site-incognito",
  // `site-freeze` — a site tab put away (the page of tabs minimized) goes
  // still: `freezeSite(tab, true)` pauses what it is playing, mutes it and
  // freezes the page (no timers, no scripts) until `freezeSite(tab, false)`,
  // which plays again what it paused. Only the page's own site tabs.
  "site-freeze",
  // `site-rest` — a site tab behind another for 5 minutes goes still the same
  // way, until it is looked at: the page says `restSite(tab, true)` when the
  // tab is out of sight, `restSite(tab, false)` when it is seen. The shell
  // keeps the time, and a tab that plays sound, may be in a call or has an
  // agent's run in it keeps going.
  "site-rest",
  // `browser-runs` — an agent's browser program, run by the shell (flag
  // `browserRuns`, ops 12-12 「egolite…独树一帜的浏览器连接」, agent tabs in
  // your tab row): an agent on this computer hands its whole program over
  // once, through a socket only this account can open, and it runs here, in
  // a sandboxed page of its own with no network, whose one power is the tabs
  // it opened. The page shows those tabs, so the door is open only while it
  // listens to `on("browser-runs")`. A run asks the page for each tab
  // (`open`): a site tab in the background, in that profile, with the
  // agent's face, answered by `browserRuns.tab(ask, id)`. How a run stands
  // comes as `state`; Stop, Take over and Hand back are the person's
  // (`browserRuns.stop` / `control`). Nothing in the page reads or acts in
  // those tabs: the shell does, never in a password field.
  "browser-runs",
  // `computer-runs` (macOS) — an agent's program for the person's own apps, run
  // by the shell (flag `computerRuns`, ops 12-24: computer use whatever the
  // model, as `browser-runs` is). The same door, under a key of its own; the
  // person says yes per agent and app in the shell's dialog. The shell draws
  // it all itself — the bar at the top of the screen with Take over, Hand back
  // and Stop — as the page may be out of sight. The door is open while the page
  // listens to `on("computer-runs")`, which says how each run stands; the page
  // answers with what the agent looks like (`computerRuns.face`). Only where
  // the app came with its driver.
  "computer-runs",
  // `computer-access` (macOS, beside `computer-runs`) — the two settings an
  // agent's run in the person's apps needs, read and opened from the page
  // before any run asks (`computerAccess`; ops 12-28, the «set up your Mafold»
  // page). The switches themselves are macOS's, in System Settings.
  "computer-access",
  // `daemon-default` — `daemon.enable(username, { byDefault: true })`: link this
  // computer without the native question (ops 12-28 「如果是在desktop, 本地电脑是
  // 默认连接上」). Not for a computer another mafold runs, nor for somebody who
  // turned it off here: that answers `cancelled`, and stays a press.
  "daemon-default",
  // `browser-profiles` (macOS) — the logins of the person's Chrome and Safari
  // profiles, brought into Mafold's browser (Settings ▸ Connections ▸ Browsers,
  // flag `browserProfiles`). `browsers.list` finds the profiles on this
  // computer; `browsers.import` copies one's cookies, as they are now, into a
  // session of its own (`profilePartition`), asking the Keychain once for
  // Chrome and needing Full Disk Access for Safari. Nothing leaves the
  // computer. A site tab in that session (a `<webview>` with its partition)
  // is signed in where the profile was; what such a tab opens comes back on
  // `on("open-profile-link")` and stays in the profile.
  "browser-profiles",
  // `site-profiles` (macOS) — Mafold's own browser profiles (Settings ▸
  // Connections ▸ Browsers, ops 12-02 「通过profiles来进行管理」): the default
  // one (`DEFAULT_PROFILE`, the sites' own session, named after the account)
  // and any made here, each a session of its own. `profiles.import` brings a
  // Chrome or Safari profile's logins into one of them and keeps them in step;
  // `setPins` keeps a profile's pinned tabs on this computer, so the Desk
  // opens with them. With it, `browsers.import`/`forget` act on the default
  // profile, and a `browser-profiles` id is never a session of its own.
  "site-profiles",
  // `site-signin` — Sign in with Mafold in Mafold's browser (flag
  // `browserSignIn`, client-shared/browserSignIn.ts): `setSiteSignIn` says
  // which accounts the sites' tabs (`SITE_PARTITION`, and each imported
  // profile's unless left out) are lent; their mafold.com pages are signed in
  // with them before they run, so a site's "Sign in with Mafold" opens on the
  // account chooser. Never incognito. Until the page has said anything the
  // tabs are left as they are; `lend: null` takes back what was lent. A
  // browser run can't read or act in a mafold.com page that is lent.
  "site-signin",
  // `chat-windows` — a conversation in a window of its own: `openChatWindow`
  // opens one (or brings it up). Such a window is the web app again with
  // `soloChat` set and only the caps of `CHAT_WINDOW_CAPS`; `closeChatWindow`
  // closes it from inside it, and from the main window closes them all (signing
  // out). The main window stays free to show the same conversation.
  "chat-windows",
  // `chat-channel-windows` — one channel of a conversation in a window of its
  // own: `openChatWindow` takes the channel, from the main window or from a
  // conversation's own, and the window says which by `soloChannel`.
  "chat-channel-windows",
  // `chat-window-return` — a conversation's own window hands it back:
  // `returnChatWindow` brings the main window up on that conversation and
  // closes this one (the ‹ at the head of its list).
  "chat-window-return",
  // `chat-window-fold` — the main window gives up a conversation it hands to a
  // window of its own (ops 11-24). `on("chat-windows")` names the ones open
  // in windows (whole conversations; on subscribing, then every change): the
  // main window doesn't show those, and their rows bring the window up.
  // `openChatWindow`'s `from` is the row it came from: the window grows out of
  // it. A window's ‹ asks `on("chat-window-fold")` where its row is, answered by
  // `foldChatWindowTo`: the window folds into it, then `navigate` opens it here.
  "chat-window-fold",
  // `desk-window` — the Desk in a window of its own (flag desk, ops 12-01
  // 「一个独立的窗口, 类似于open in new window. Everything, 包括photos和
  // videos」): what a chat opens — a link, a document, a PDF, a picture or a
  // clip — goes there as a tab. `openDesk` hands it one (`DeskOpen`) and
  // brings the window up, making it first if need be. That window is the web
  // app again with `desk` set and only `DESK_WINDOW_CAPS`: it hears each on
  // `on("desk-open")` (what came before it listened waits for it), holds the
  // tabs and their sites, and `closeDesk` closes it (its red light, its last
  // tab). A link a site there opens comes to it, not to the main window.
  "desk-window",
  // `desk-drawn` — the Desk drawn by the main page (flag desk, ops 12-01
  // 「我想要秒开」): instead of `openDesk` loading the app again in a window
  // of its own, the main page opens that window itself —
  // `window.open("about:blank", DESK_FRAME)`, once — and draws the Desk into
  // its document: no second app, no sign-in, no socket, the window is up in
  // the time it takes to make one. That document has no host of its own: the
  // main page speaks for it. `deskControl` shows the window or works its
  // lights; `on("desk-window")` says it went full screen and back; a shortcut
  // pressed on one of its sites comes on `on("desk-command")`, and a link one
  // of them opens comes on `open-link` as any other (the page sends it to the
  // Desk). Its sites are `<webview>`s of that document. Where the shell has
  // both, the page uses this one; `desk-window` stays for an older page.
  // The window is made out of sight (ops 12-01「同进程的第二个窗口 这个窗口可
  // 以空渲染」): the page opens it ahead, empty, and `deskControl("show")`
  // brings it up with its first tab already in it. Closing it puts it away
  // rather than ending it — `deskControl("hide")` from its red light or last
  // tab; its close button, ⌘W or Alt+F4 the shell hides and says so on
  // `on("desk-window")` — and the page empties it, so the next open is only
  // showing a window. A reload of the main page, signing out
  // (`deskControl("close")`) and quitting end it.
  "desk-drawn",
  // `desk-tabs` — several Desks, and tabs carried between windows (flag desk,
  // ops 12-02: a tab of the main window's page or of a Desk is dragged out
  // into a Desk of its own, onto another Desk, or back onto the main window).
  // On top of `desk-drawn`: the main page may open more Desk windows than the
  // one it keeps — `window.open("about:blank", deskFrame(n), "left=…,top=…")`,
  // placed at those screen points (kept on a display), shown at once — and it
  // names the one it means: `deskControl(action, frame)`, and
  // `on("desk-event")` for each ({frame, state} as `desk-window` says it,
  // {frame, command} as `desk-command` does). The kept one (`DESK_FRAME`)
  // still hides when closed; the others end, and the page hears `pagehide`.
  // A tab held out of its window floats in the drag layer — the main page's
  // `window.open("about:blank", DESK_DRAG_FRAME)`: no frame, see-through,
  // over every window, never pressed and never focused — which
  // `deskDrag("show")` lays over the display the pointer is on and
  // `deskDrag("hide")` puts away. `deskPointer(screenX, screenY)`, a pointer
  // event's own, says which of the app's windows is under it (where they
  // overlap, the one used last) and where, in that window's page and in the
  // drag layer's; the layer follows it from display to display.
  "desk-tabs",
  // `open-app` — a site on a tab sending the person to another program on this
  // computer (`tg:`, `zoommtg:`, `slack:`, `vscode:` …) is asked about, as
  // Chrome asks "Open Telegram?" (ops 12-01): the shell names the program the
  // system would open and asks the page whose tab it is on `on("open-app")`
  // (`OpenAppAsk`); the page draws the question in the window the site is in
  // and answers `answerOpenApp`. Only after the person pressed or typed in the
  // site, only when the system has a program for it, never for the schemes
  // nothing should open (mafold-desktop policy.ts `appLinkScheme`). "Always
  // allow" is kept per site and scheme with what the site was allowed
  // (`clearSiteData` forgets it). While nobody listens — an older page — such
  // a link is refused, as before.
  "open-app",
  // `download-files` — a Download the page handed over to save
  // (mafold-web lib/statusIsland.ts) can show where it went: `downloads.saved`
  // turns the hand-over's `blob:` link into a token once the file is in, and
  // with it `show` opens its folder with the file picked, `saveAs` copies it
  // where the person picks in the system's own dialog, `exists` says it is
  // still there. The page never sees a path. Remembered across launches.
  "download-files",
  // `open-files` — a Download that came in opens in another program on this
  // computer (ops 12-01, the Desk's "Can't open this file here"):
  // `downloads.open` hands it to the program the system opens that kind of file
  // with, `downloads.openWith` first asks which (macOS: the Applications folder
  // in the system's own dialog; Windows: its "How do you want to open this
  // file?"). By the same token as `show`; never a file that would run as a
  // program (`opensAsProgram`) — the shell refuses those whatever the page asks.
  "open-files",
  // `site-downloads` — what a site on a tab downloads is told to the page as
  // it goes (`on("site-download")`, SiteDownload): its name, how far, and once
  // it is in the token `downloads.show`, `open` and `saveAs` take.
  // `downloads.cancel` stops one, `downloads.retry` tries a failed one again.
  // Never the link or the path.
  "site-downloads",
  // `site-history` — what an address box completes from (ops 12-22 «地址栏和
  // 搜索框的联想»): the shell writes down where the sites' tabs go, one history
  // a browser profile, on this computer only, with what Chrome remembers of the
  // browser profiles brought in beside it. `history.keep(true)` turns it on:
  // until the page says so nothing is written and nothing is found. `find`
  // answers what was typed; `suggest` asks Google for searches, with no cookie
  // (the page never asks it from an incognito tab, or for an address);
  // `went` says an address box sent a tab there; `forget` takes a page out.
  // Never an incognito tab's visits, nor those of an agent's run.
  "site-history",
  // `site-logins` (macOS) — the passwords Mafold's browser keeps (ops 12-22
  // «password的记忆和填充»), sealed, one list a browser profile, on this
  // computer only. `logins.keep(true)` turns it on. `on("site-login")` then says
  // when a sign-in field was pressed that the shell has logins for (`fill` puts
  // one in), and when someone signed in with one it hasn't (`save`).
  // `profiles.passwords` brings a Chrome profile's in and keeps them in step.
  // The page never gets a password: `show` puts one on screen in the shell's
  // own dialog, after Touch ID. Never an incognito tab, an agent's own profile,
  // or a tab an agent's run holds.
  "site-logins",
  // `update` — the shell's own new version: `on("update")` (checking,
  // downloading, ready, error) and `update` (restart into it, check now). Only
  // the shell has a version to install: the page updates by being the live site.
  "update",
  // `update-lane` — the shell updates from nightly while an account with the
  // flag `nightlyUpdates` is signed in on the page (ops 12-22): the page says
  // which lane (`update.setLane`), the shell keeps it across launches.
  "update-lane",
  // `close-tab-key` — ⌘W (Ctrl+W) pressed anywhere in the main window, an
  // app's frame included, comes as the command `close-tab` while the page has a
  // tab on screen (`setCloseTabKey(true)`), instead of closing the window (ops
  // 12-22). A new document starts from false.
  "close-tab-key",
  // `process-metrics` — Settings ▸ Performance (flag perfPanel, ops 12-07)
  // shows what each of the app's processes costs: `processMetrics()` answers
  // with one `ProcessRow` per process the shell has (its own, the GPU's, a
  // window's page, a site's tab) — what it is, its CPU and its memory. A
  // site's tab says only its site, never the page it is on; a conversation's
  // own window says which conversation. The shell samples them every
  // PROCESS_SAMPLE_MS from launch whether or not anyone asks (ops 12-07
  // 「需要自啟動來採樣」), and `processHistory()` hands over the last hour.
  "process-metrics",
  // `perf-log` — the performance log (flag perfPanel, ops 12-09 「日志弄到非常
  // 非常详细 以及更精准的采样 然后保存7天 … 1GB就都能接受」): the shell writes
  // what the app costs, second by second, into a folder of its own on this
  // computer, PERF_LOG_DAYS days of it, at most PERF_LOG_MAX_BYTES. The main
  // page turns it on and off (`perfLog.set`, from the flag) and reads its size
  // (`perfLog.info`); every window's page says where it is and what runs on it
  // every PERF_PAGE_MS (`perfLog.state`, PerfPageState) and each media send
  // once it ends (`perfLog.send`, PerfSend). Nothing in it leaves
  // the computer; `perfLog.show` opens the folder.
  "perf-log",
  // `wechat-stickers` (macOS, Windows) — the stickers WeChat keeps on this
  // computer, for Settings ▸ Stickers ▸ Import (flag `stickerImport`, ops 12-28).
  // `wechat.stickers` asks the person first, in the shell's own dialog, once per
  // launch, then lists them, newest first, under names made up for this list;
  // `wechat.thumbs` and `wechat.read` hand over the pictures. WeChat's files are
  // only read, and nothing leaves the computer until the page uploads what the
  // person picked. A moving sticker comes in WeChat's own format, which the page
  // turns into a GIF (mafold-web lib/wechatSticker).
  "wechat-stickers",
] as const;

export type HostCap = (typeof HOST_CAPS)[number];

/** What a conversation's own window offers. The badge, the tray and everything
 *  about this computer stay the main window's. `notify` is here so that the page
 *  doesn't turn to Web Push; the shell drops it, the main window notifies. Its
 *  lights and its corners are the page's, as the main window's are (macOS: the
 *  shell drops the caps that OS lacks). */
export const CHAT_WINDOW_CAPS: readonly HostCap[] = ["notify", "external-links", "chat-windows", "chat-channel-windows", "chat-window-return", "window-controls", "window-caption", "window-arrange", "window-corners", "perf-log"];

/** What the Desk's window offers (`desk-window`): its sites and its lights.
 *  `notify` as in a conversation's window: the page doesn't turn to Web Push,
 *  and the main window notifies. An agent using a tab, a tab put away, the
 *  sites' sign-in and everything about this computer stay the main window's. */
export const DESK_WINDOW_CAPS: readonly HostCap[] = ["notify", "external-links", "commands", "site-tabs", "site-incognito", "browser-profiles", "site-profiles", "site-history", "open-app", "window-controls", "window-caption", "window-arrange", "window-corners", "perf-log"];

/** One thing for the Desk (`openDesk`, `on("desk-open")`): a link, as a tab of
 *  the sites' own, incognito, or in a browser profile — or a file, which the
 *  page reads as its file tab (client-shared/appTabs.ts `FileTab`). The shell
 *  carries it and reads no more of it than its size (`MAX_DESK_OPEN`). */
export type DeskOpen =
  | { kind: "site"; url: string; incognito?: true; profile?: { id: string; name: string } }
  | { kind: "file"; file: Record<string, unknown> };

/** `open-app`: a site on a tab asks to open another program. The page asks
 *  the person, in the window the site is in, and answers with `id`. */
export interface OpenAppAsk {
  /** The shell's name for this question; nothing else of it comes back. */
  id: string;
  /** The program, as the system names it ("Telegram"). */
  app: string;
  /** The site asking, as an origin ("https://t.me"). */
  origin: string;
  /** On a tab of the Desk the main page draws (`desk-drawn`), not its own. */
  desk?: true;
  /** `desk-tabs`: which drawn Desk (its frame name). */
  frame?: string;
}

/** What `downloads.open` came to. `opened`: a program has it. `cancelled`:
 *  the person closed the choice of program. `missing`: the file isn't where it
 *  was saved (moved, deleted) — download it again. `refused`: it would run as a
 *  program. `failed`: the system couldn't open it (no program for it). */
export type OpenFileResult = "opened" | "cancelled" | "missing" | "refused" | "failed";

/** File kinds that run as a program, or start one, when opened — an app, an
 *  installer, a script, a shortcut to one: `open-files` never opens these, it
 *  only shows them in their folder (what Chrome holds back as dangerous). */
const RUNS_AS_PROGRAM = new Set([
  // macOS
  "app", "command", "tool", "terminal", "workflow", "action", "pkg", "mpkg", "prefpane", "kext", "osax", "scpt", "scptd", "applescript", "webloc", "inetloc", "fileloc", "afploc", "ftploc", "mailloc", "dmg", "definition",
  // Windows
  "exe", "com", "bat", "cmd", "msi", "msp", "msix", "msixbundle", "appx", "appxbundle", "appref-ms", "application", "scr", "pif", "cpl", "msc", "hta", "lnk", "url", "scf", "reg", "inf", "ins", "isp", "gadget", "settingcontent-ms", "library-ms", "search-ms", "diagcab", "vb", "vbs", "vbe", "js", "jse", "wsf", "wsh", "ws", "wsc", "sct", "ps1", "ps1xml", "ps2", "psc1", "psm1", "psd1", "mshxml", "xbap", "vhd", "vhdx", "iso", "img", "chm",
  // Anywhere an interpreter is the program for it
  "sh", "bash", "zsh", "csh", "ksh", "fish", "py", "pyw", "pyc", "pyz", "pl", "rb", "php", "jar", "jnlp", "lua", "tcl", "desktop", "run", "bin", "out", "elf", "deb", "rpm", "appimage", "snap", "flatpakref",
]);

/** `name` would run as a program when opened (by its extension; a name with
 *  none could be anything, so it counts as one too). */
export function opensAsProgram(name: string): boolean {
  const base = name.trim().replace(/[.\s]+$/, "").split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return true;
  return RUNS_AS_PROGRAM.has(base.slice(dot + 1).toLowerCase());
}

/** The frame name the main page opens the drawn Desk's window under
 *  (`desk-drawn`): the one `window.open` from it the shell lets through as a
 *  window of the app's own. */
export const DESK_FRAME = "mafold-desk";

/** `desk-tabs`: the frame name of the main page's nth drawn Desk — the kept
 *  one is 0, `DESK_FRAME` itself. */
export const deskFrame = (n: number): string => (n > 0 ? `${DESK_FRAME}:${n}` : DESK_FRAME);
/** The most Desks at once (`desk-tabs`), the kept one included. */
export const MAX_DESKS = 24;
/** A frame name `deskFrame` gives. */
export const isDeskFrame = (name: string): boolean => {
  if (name === DESK_FRAME) return true;
  const m = /^mafold-desk:([1-9]\d?)$/.exec(name);
  return !!m && Number(m[1]) < MAX_DESKS;
};

/** `desk-tabs`: the frame name of the drag layer — where a tab held out of its
 *  window is drawn. */
export const DESK_DRAG_FRAME = "mafold-desk-drag";

/** `desk-tabs`: what happened to one drawn Desk's window. */
export type DeskEvent =
  | { frame: string; state: "hidden" | "fullscreen" | "windowed" }
  | { frame: string; command: HostCommand };

/** `desk-tabs`: the main window (`"main"`) or a drawn Desk (its frame name)
 *  under the pointer, null over anything else. */
export interface DeskPointer {
  over: string | null;
  /** In that window's page, CSS px from its viewport's top-left (0 when over nothing). */
  x: number;
  y: number;
  /** In the drag layer's page, CSS px. */
  lx: number;
  ly: number;
  /** On the screen, in points: what `window.open`'s `left`/`top` take. */
  sx: number;
  sy: number;
}

/** `deskDrag`: the drag layer shown over the pointer's display, or put away. */
export type DeskDragAction = "show" | "hide";

/** What `deskControl` does to the drawn Desk's window (`desk-drawn`): bring it
 *  up, put it away (kept, out of sight, for the next open), end it, or what
 *  its lights do. `reveal`: up if it was out of sight, without
 *  taking the keyboard — an agent's run put a tab in it (`browser-runs`); a
 *  shell older than that refuses it. */
export type DeskAction = "show" | "hide" | "close" | "minimize" | "zoom" | "fullscreen" | "reveal";
export const DESK_ACTIONS: readonly DeskAction[] = ["show", "hide", "close", "minimize", "zoom", "fullscreen", "reveal"];

/** The most one `DeskOpen` carries, as JSON: a chat's pictures and clips are
 *  its media tab's strip, a few hundred lines at most. */
export const MAX_DESK_OPEN = 1024 * 1024;

/** The main window's corners under `window-corners`, in points, in macOS's
 *  continuous curve: CSS gets the same corner from `corner-shape: squircle` at
 *  55, within half a pixel, and it is as big as a 30 circle. The chat list's frame
 *  (mafold-web lib/sidebarWidth.ts `listCorners`) stands 2 from the window's top
 *  and 3 from its side, and runs beside this curve at that distance. */
export const WINDOW_CORNER = 30;

/** Each of the main window's corners its own (`setWindowCorner`), in points,
 *  in the same curve, from none to `WINDOW_CORNER`. */
export interface WindowCorners {
  tl: number;
  tr: number;
  br: number;
  bl: number;
}

/** `soloChannel` and `openChatWindow`'s channel for a conversation's #all, which
 *  has no channel id. */
export const ALL_CHANNEL = "all";

export type HostOs = "macos" | "windows";

/** One unread conversation, as the tray menu lists it. */
export interface UnreadEntry {
  convId: string;
  title: string;
  preview: string;
  count: number;
}

/** What the badge counts (already filtered by mute + badge prefs) and the
 *  first few conversations behind it. */
export interface UnreadSummary {
  total: number;
  top: UnreadEntry[];
}

export interface HostNotification {
  convId: string;
  msgId?: string;
  /** Absent: the conversation's #all. */
  channelId?: string;
  title: string;
  body: string;
  silent: boolean;
}

/**
 * Whether the system lets the app show notifications. There is no system call
 * for it the shell can make, so this is what it has SEEN: the last notification
 * it showed (`allowed`) or the system refused (`blocked`). `unknown` until then,
 * and again after it opened the system's settings, where it may have changed.
 */
export type NotifyPermission = "allowed" | "blocked" | "unknown";

export type HostCommand =
  | "new-chat"
  | "quick-switcher"
  | "focus-composer"
  | "settings"
  | "next-chat"
  | "prev-chat"
  // `site-tabs`: pressed in a site, whose keys never reach the page.
  | "focus-address"
  | "close-tab"
  | "new-incognito";

export const HOST_COMMANDS: readonly HostCommand[] = [
  "new-chat",
  "quick-switcher",
  "focus-composer",
  "settings",
  "next-chat",
  "prev-chat",
  "focus-address",
  "close-tab",
  "new-incognito",
];

export type Appearance = "light" | "dark" | "system";

export interface OAuthResult {
  code?: string;
  error?: string;
}

export type HostEventName = "navigate" | "share" | "command" | "resume" | "daemon" | "window" | "notify-permission" | "update" | "logs" | "open-link" | "open-incognito-link" | "open-profile-link" | "browser-runs" | "computer-runs" | "chat-windows" | "chat-window-fold" | "desk-open" | "desk-window" | "desk-command" | "desk-event" | "open-app" | "site-download" | "site-login";

/** A page of a profile's history (`site-history`), its icon as a `data:` link. */
export interface SiteVisit {
  url: string;
  title: string;
  icon?: string;
}

/** What was typed could be (`history.find`). */
export interface SiteFound {
  /** Somewhere gone to before that it is the beginning of: `text` starts with
   *  what was typed (`github.com` for `git`). */
  complete?: SiteVisit & { text: string };
  /** The pages it finds, best first, `complete` left out. */
  pages: SiteVisit[];
}

/** A login the shell keeps (`site-logins`), as the page knows it: never its
 *  password. */
export interface SiteLogin {
  id: string;
  /** `github.com` */
  site: string;
  user: string;
  from: "mafold" | "chrome";
}

/** `on("site-login")`. `tab`: the site's `<webview>`'s `getWebContentsId()`. */
export type SiteLoginEvent =
  /** A sign-in field was pressed. `box`: where it is in the tag, in px. */
  | { kind: "offer"; id: string; tab: number; box: { x: number; y: number; width: number; height: number }; logins: SiteLogin[] }
  /** The person went on without it: put the list away. */
  | { kind: "away"; tab: number }
  /** Signed in with one that isn't kept, or (`update`) another password. */
  | { kind: "save"; id: string; tab: number; site: string; user: string; update: boolean };

/** A site tab's download as it stands (`site-downloads`). */
export interface SiteDownload {
  id: string;
  name: string;
  mime: string;
  /** `cancelled`: by the person; there is nothing to show. */
  state: "running" | "done" | "failed" | "cancelled";
  received: number;
  /** 0: the site didn't say. */
  total: number;
  /** From an incognito tab: only those tabs show it. */
  incognito?: true;
  /** `failed` only: `downloads.retry` can try it again. */
  retry?: true;
  /** `done` only: what names the file from here. */
  token?: string;
}

/** A box in the page, CSS px from the top-left of its viewport (`chat-window-fold`). */
export interface PageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One thing on a site a browser run can act on (its `look`): its ref,
 *  what it is, what it says, and where it is in the site's viewport
 *  (CSS px). `off`: outside the viewport now. */
export interface SiteAgentItem {
  ref: string;
  role: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  off?: boolean;
  /** What a list (`<select>`) has to pick from. */
  options?: string[];
}

/** What an agent sees of its tab. `text`: the page's words, cut short.
 *  `shot`: a JPEG of the viewport as a data: URL, only when asked for. */
export interface SiteAgentLook {
  url: string;
  title: string;
  w: number;
  h: number;
  items: SiteAgentItem[];
  text: string;
  shot?: string;
}

export const SITE_AGENT_KEYS = ["Enter", "Tab", "Escape", "Backspace", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", "Space"] as const;
export type SiteAgentKey = (typeof SITE_AGENT_KEYS)[number];

/** How an agent's browser run stands (`browser-runs`): the agent is
 *  `working`; it asked the person for a step (`needs-you`, `why` says which)
 *  or the person took over (`yours`), and either way its tabs wait for
 *  `control(run, "agent")`; or it ended, its tabs left to the person. */
export const BROWSER_RUN_STATES = ["working", "needs-you", "yours", "done", "failed", "stopped"] as const;
export type BrowserRunState = (typeof BROWSER_RUN_STATES)[number];

/** The last states a run has. */
export const BROWSER_RUN_ENDS: readonly BrowserRunState[] = ["done", "failed", "stopped"];

/**
 * `browser-runs` events:
 *   - `open` — a run wants a tab: open a site tab in the background (not
 *     shown, not focused) in `profile`'s session (`sessionOfProfile`), on
 *     `url`, marked as `agent`'s, and answer `browserRuns.tab(ask, id)` with
 *     its `<webview>`'s `getWebContentsId()` once it has one (`dom-ready`:
 *     at `did-attach` it may throw), or `null`. Unanswered within
 *     `BROWSER_RUN_ASK_MS`, it's a no. While a run has it, keep it drawn and
 *     out of sight: laid out at the size the page's tabs have, under the tab
 *     shown or see-through (`opacity: 0`, no pointer). Not `visibility:
 *     hidden`, `display: none` or off the page: Chromium doesn't draw a site
 *     there, and the agent can't see what isn't drawn (e2e browserRuns.spec).
 *     `stack`: the tab stack it goes in, by name (ops 12-21 「给agent要能创建
 *     tabStack的功能」).
 *   - `state` — how a run stands now, and its tabs (`<webview>` ids). Sent on
 *     every change, and to a page that starts listening, for each live run.
 *   - `close` — the program closed one of its tabs: close it.
 *   - `row` — every tab open in the app, the person's too (ops 12-22
 *     「不管什么tabs agent都能关」): close those `close` names, then answer
 *     `browserRuns.row(ask, {tabs, closed})`: the tabs open now, and how many
 *     went. Unanswered within `BROWSER_RUN_ASK_MS`, it's a no.
 *   - `resume` — a run takes back a tab its agent's earlier run left (ops
 *     12-22: a run a step left ten tabs of one site): `tab` is its id in the
 *     row. Only a tab this agent opened (`by`), in `profile`, not private and
 *     in no run now: mark it, load it if it isn't, and answer as `open`. One
 *     `run` has already: answer with it, as it is.
 *   - `place` — a run is about to open a `mafold://` address (ops 12-27
 *     「我希望mafold browser use可以用这些mafold://」), a file or an app: answer
 *     `browserRuns.place(ask, who)` with who is signed in here. The tab itself
 *     is asked for with `open`, on the address's web link (`/open/…`), and that
 *     page draws the one thing and nothing around it (web lib/placeAlone.ts).
 *     Unanswered within `BROWSER_RUN_PLACE_MS`, the page is older than this.
 * A run that `failed` closes the tabs it opened, but none it resumed and none
 * the person has looked at, pinned or has on screen.
 */
export type BrowserRunsEvent =
  | { kind: "open"; ask: string; run: string; agent: string; profile: string; url: string; stack?: string }
  | { kind: "state"; run: string; agent: string; profile: string; state: BrowserRunState; why?: string; tabs: number[] }
  | { kind: "close"; run: string; tab: number }
  | { kind: "row"; ask: string; run: string; agent: string; close?: string[] }
  | { kind: "resume"; ask: string; run: string; agent: string; profile: string; tab: string }
  | { kind: "place"; ask: string; run: string; agent: string; place: string };

/** How long the page has to say who a `place` is opened as: it only looks it up. */
export const BROWSER_RUN_PLACE_MS = 3_000;

/** Who a place is opened as (`browserRuns.place`). */
export interface PlaceSession {
  userId: string;
  username: string;
  token: string;
}

/** A tab open in the app, as an agent's program sees it (`browser.row()`). */
export interface BrowserRowTab {
  /** What closes it: good until it closes. */
  id: string;
  kind: "site" | "app" | "file";
  /** "" for an app, a file and an incognito tab: that one says nothing of
   *  where it is, only that it is there. */
  url: string;
  title: string;
  /** The agent that opened it. */
  by?: string;
  /** The tab stack that agent opened it for. */
  stack?: string;
  /** The browser profile it is in, by name; absent: the default. */
  profile?: string;
  /** The one open on its page now. */
  active?: true;
  pinned?: true;
  incognito?: true;
  /** A run works in it now. */
  busy?: true;
}

export interface BrowserRow {
  tabs: BrowserRowTab[];
  closed: number;
}

/** `computer-access`: macOS's Accessibility and Screen Recording, for Mafold. */
export interface ComputerGrants {
  accessibility: boolean;
  screen: boolean;
}

/** `computer-runs`: how an agent's run in the person's apps stands. `app`: the
 *  one it is in now, by name; "" before the first. The states are a browser
 *  run's. */
export interface ComputerRunsEvent {
  run: string;
  agent: string;
  app: string;
  state: BrowserRunState;
  why?: string;
}

/** What an agent looks like, for the shell's bar: its name, its picture (an
 *  https address) and the accent the person picked, with the ink on it. */
export interface ComputerRunFace {
  name: string;
  image?: string;
  accent?: string;
  onAccent?: string;
}

/** How long a run waits for the page to answer an `open` or a `resume`. */
export const BROWSER_RUN_ASK_MS = 10_000;

/** Where sites on the app page keep their logins (`site-tabs`). Never the
 *  page's own session: a site can't see the Mafold sign-in, and nothing a site
 *  stores reaches the page. */
export const SITE_PARTITION = "persist:mafold-sites";

/** Where incognito tabs keep theirs (`site-incognito`). No `persist:`: Electron
 *  holds this session in memory, so nothing of it reaches the disk. */
export const SITE_INCOGNITO_PARTITION = "mafold-sites-incognito";

/** A browser whose profiles can be brought in (`browser-profiles`). */
export type BrowserKind = "chrome" | "safari";
export const BROWSER_KINDS: readonly BrowserKind[] = ["chrome", "safari"];

/** A profile of a browser on this computer (`browsers.list`). */
export interface BrowserProfile {
  /** Stable on this computer: `chrome:Profile 1`, `safari:default`. */
  id: string;
  browser: BrowserKind;
  /** What the browser calls it ("Work", "Person 1"). */
  name: string;
  /** The account the browser is signed in with, when it says. */
  email?: string;
  /** This computer's name ("MacBook-Pro-4"), for the connection's label. */
  machine: string;
  /** Sites it holds logins for, as `list` read them; null when they can't be
   *  read yet (Safari without Full Disk Access). */
  sites: number | null;
  /** When its logins were last brought in (unix seconds); absent = never. */
  imported_at?: number;
  /** How many sites it holds (brought in, and kept in step since). */
  imported_sites?: number;
  /** When it was last synced with the browser (unix seconds); absent = not
   *  yet, or a shell from before syncing. */
  synced_at?: number;
}

/** A site a profile holds logins for (`browsers.sites`): its registrable
 *  domain ("github.com") and how many cookies it has. */
export interface BrowserSite {
  site: string;
  cookies: number;
}

/** Why a profile couldn't be read: the Keychain said no (Chrome), Mafold has
 *  no Full Disk Access (Safari), the profile is gone, another import of it
 *  is running, or anything else (`detail`, for the log). */
export type BrowserError = "keychain" | "full-disk-access" | "gone" | "busy" | "failed";

/** Why `browsers.list` has nothing of a browser: it has no data on this
 *  computer (`absent`), it has some but no profile with sign-ins (`unused`),
 *  macOS kept Mafold out of its folder, or reading it failed. */
export type BrowserNone = "absent" | "unused" | "full-disk-access" | "failed";

/** Why there are no stickers to pick from. `refused`: the person said no;
 *  `absent`: WeChat 4 has none on this computer; `locked`: it has, and what
 *  opens them isn't here (WeChat was never signed in here, or keeps it
 *  elsewhere by now); `no-access`: the system kept WeChat's folder from the app
 *  (macOS asks the person itself). */
export type WeChatStickersError = "refused" | "absent" | "locked" | "no-access" | "failed";
export type WeChatStickersResult = { ok: true; ids: string[] } | { ok: false; error: WeChatStickersError };
/** The most small pictures one `wechat.thumbs` call answers. */
export const WECHAT_THUMBS_MAX = 60;

export type BrowserImportResult =
  | { ok: true; sites: number; cookies: number; at: number }
  | { ok: false; error: BrowserError; detail?: string };

export type BrowserPasswordsResult = { ok: true; count: number } | { ok: false; error: BrowserError };

export type BrowserSitesResult = { ok: true; sites: BrowserSite[] } | { ok: false; error: BrowserError; detail?: string };

/** What the sites' tabs are lent (`site-signin`): client-shared
 *  browserSignIn.ts's `Lend`, and the imported profiles left out. */
export interface SiteSignIn {
  lend: {
    session: { userId: string; username: string; token: string } | null;
    accounts: { token: string; username: string; userId: string; display_name?: string; avatar?: unknown; kind?: "human" | "bot" }[];
  } | null;
  skipProfiles: string[];
}

/** The session a profile's logins live in: one per profile, on disk, never
 *  the sites' own (`SITE_PARTITION`) nor another profile's. */
export const PROFILE_PARTITION_PREFIX = "persist:mafold-profile-";
export function profilePartition(id: string): string {
  return PROFILE_PARTITION_PREFIX + id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/** The profile every site tab is in unless it says otherwise (`site-profiles`):
 *  the sites' own session, named after the account it belongs to. */
export const DEFAULT_PROFILE = "default";

/** Where a profile's tabs keep their logins: the default one is the sites'
 *  own session; any other, one of its own. */
export function sessionOfProfile(id: string): string {
  return id === DEFAULT_PROFILE ? SITE_PARTITION : profilePartition(id);
}

/** A tab pinned in a profile (`site-profiles`): where it goes, and what it was
 *  called when it was pinned. */
export interface ProfilePin {
  url: string;
  title: string;
}

/** A Chrome or Safari profile brought into one of Mafold's, and kept in step. */
export interface ProfileImport {
  /** The `browsers.list` id: `chrome:Profile 1`, `safari:default`. */
  source: string;
  browser: BrowserKind;
  /** What the browser calls it, when it was last seen on this computer. */
  name: string;
  imported_at: number;
  /** Sites of it held now. */
  imported_sites: number;
  /** The ones picked in Choose sites; absent = all of them. */
  sites?: string[];
  synced_at?: number;
  /** `site-logins`: its passwords are brought in too, this many now. */
  passwords?: number;
}

/** One of Mafold's browser profiles (`profiles.list`), the default first. */
export interface SiteProfileInfo {
  /** `DEFAULT_PROFILE`, or `p-` and 8 hex digits for one made here. */
  id: string;
  /** "" for the default: the page names it after the account. */
  name: string;
  /** The agent whose own it is (`mafold browser run --profile own`), by its
   *  whole username; absent for the person's own. */
  agent?: string;
  imports: ProfileImport[];
  pins: ProfilePin[];
}

/** The most pins a profile keeps. */
export const MAX_PROFILE_PINS = 50;

/** What `open-profile-link` carries: the link, and the profile it stays in. */
export interface ProfileLink {
  profile: string;
  url: string;
}

/** Which releases of the shell a computer gets (`update-lane`): every one as it
 *  is cut, or the ones promoted to everybody. */
export type UpdateLane = "nightly" | "stable";

/**
 * The shell's own update, as far as it has got. `ready` stays until the shell
 * restarts into it: a later check, a failed one, or the same version downloaded
 * again does not take it back — only a different version replaces `next`.
 */
export interface HostUpdate {
  /** The running shell's version (`MafoldHost.version`). */
  current: string;
  phase: "idle" | "checking" | "downloading" | "ready" | "error";
  /** `downloading` / `ready`: the version on its way, or waiting for a restart. */
  next?: string;
  /** `downloading`: 0–100, whole numbers. */
  percent?: number;
  /** When a check last answered "nothing new" or "a new version" (ms since the
   *  epoch) — what "up to date" after a manual check rests on. Checks while a
   *  version is downloading or ready are no news and leave it as it was. */
  checkedAt?: number;
  /** The version this shell ran before, on its first run after updating —
   *  however it was installed (the restart, or quitting). Every state of that
   *  run carries it, and the page hears it again each time it starts
   *  listening: say "up to date" once per version. Not on a new install, a
   *  downgrade, or the first run after a shell that did not write its version
   *  down yet (0.1.3 and before). */
  updatedFrom?: string;
  /** Rides one event only, never `update.state()`: the person asked the tray
   *  or the menu to restart, and the page decides whether now is a good time. */
  ask?: true;
}

/** The window, as the page needs to draw its own controls. In full screen
 *  macOS hides the window's chrome, and the page hides its lights with it. */
export interface WindowState {
  fullscreen: boolean;
  /** `window-caption` only: maximized, snapped or full screen — the window has
   *  no round corners. */
  square?: boolean;
  /** `window-caption` only: "zoom" puts the window back. */
  maximized?: boolean;
  /** `desk-window` only: the shell put the drawn Desk's window away (its
   *  close button, ⌘W, Alt+F4) — the page empties it. */
  hidden?: boolean;
}

export type WindowAction =
  | "close"
  | "minimize"
  | "zoom"
  // `window-arrange` only:
  | "fullscreen"
  | "fill"
  | "center"
  | "tile-left"
  | "tile-right";

/** The page's layout as `window-titlebar` hears it: "phone" below the web's
 *  desktop breakpoint (1024 CSS px, so page zoom moves it), "wide" from it. */
export type WindowLayout = "phone" | "wide";

export const WINDOW_LAYOUTS: readonly WindowLayout[] = ["phone", "wide"];

/** Every action, for validating what arrives over the bridge. */
export const WINDOW_ACTIONS: readonly WindowAction[] = ["close", "minimize", "zoom", "fullscreen", "fill", "center", "tile-left", "tile-right"];

/**
 * This computer as a place bots run (mafold-cli's supervisor, managed by the
 * shell). `foreign`: the supervisor here isn't the shell's to manage — see
 * {@link DaemonStatus.foreign} for why. The shell then only looks, never
 * starts, stops or updates it, because `mafold up` from another binary would
 * take the service over.
 */
export interface DaemonStatus {
  /** `outdated`: a mafold too old to report its status to the shell (before
   *  `status --json`); `enable` updates it first. `version`: the mafold on
   *  disk. `running`: the version the supervisor here runs, while one runs and
   *  says (absent from an older cli or shell) — an update or a rollback
   *  changes `version` first, and the two differ until the supervisor
   *  restarts onto it. */
  cli: { installed: boolean; version?: string; outdated?: boolean; running?: string };
  supervisor: "running" | "stopped" | "absent" | "foreign";
  /** `foreign` only: why, as mafold-cli's `supervisor.not_ours` says it (the
   *  page words each) — `elsewhere`: the service runs another install's mafold
   *  (Homebrew, a dev build, one that is gone) · `by_hand`: a supervisor no
   *  service manager started (`mafold supervise` in a terminal) ·
   *  `update_flag`: the service was set up with `--no-auto-update`, the old
   *  way to keep updates off — and whatever a newer cli adds. Turning
   *  automatic updates off in settings (`setAutoUpdate`) is none of these.
   *  An older shell says `foreign` without why. */
  foreign?: string[];
  /** People signed in on this computer (the supervisor serves all of them). */
  accounts: string[];
  /** This computer, as Mafold keys its rows (`HarnessHost.device_id`) — how
   *  the page tells this one from the person's other computers. Absent from a
   *  shell or a cli that doesn't say. */
  deviceId?: string;
  /** `pid`: the bot's process while it runs (absent from an older shell).
   *  `turnSince`: when the reply it is writing now began, epoch seconds. */
  bots: { name: string; harness: string; running: boolean; busy: boolean; pid?: number; turnSince?: number }[];
  /** `health`: can this runtime's login take a turn right now — the cli's own
   *  probe, as it said it. Absent from an older cli or shell, and for a
   *  runtime the cli doesn't probe. */
  harnesses: { id: string; available: boolean; version?: string; health?: RuntimeHealth }[];
  /** What needs a person on this computer, worst first — mafold-cli's
   *  `machine::issues`, codes as it says them (the page words them). Absent
   *  from an older cli or shell: that is "not said", not "nothing wrong". */
  issues?: MachineIssue[];
  /** mafold-cli's own updates. Absent from an older cli or shell. */
  update?: CliUpdate;
  /** "cached": this computer holds the connections key; "device": not yet. */
  vault: "cached" | "device" | "none";
  /** What the shell is doing about it right now. `error`: a
   *  {@link DaemonActionError} (an older shell sent what the command printed);
   *  `detail`: what it printed, for the log — never for the page. */
  task: null | { step: "install" | "login" | "unlock" | "start" | "stop" | "relogin"; error?: string; detail?: string };
}

/**
 * Why starting or stopping the bots on this computer didn't happen — or why it
 * can't be said that it did. It counts only once this computer's status reads
 * back as asked (running and signed in; stopped; signed out), never on a
 * command's exit code. The page words each (`desktop.action.*`); a code it
 * doesn't know — or an older shell's prose — reads as `failed`.
 * - `unverified`: the command ran, but the status read back didn't change
 * - `timeout`: the computer didn't answer in time
 * - `cli_missing`: no mafold here, and it couldn't be put in place
 * - `unsupported`: the mafold here is too old to be managed, and updating it failed
 * - `busy`: the shell is already starting or stopping it
 * - `foreign`: set up from the command line — the shell only looks
 * - `cancelled`: the person said no in the dialog
 * - `failed`
 */
export type DaemonActionError =
  | "unverified"
  | "timeout"
  | "cli_missing"
  | "unsupported"
  | "busy"
  | "foreign"
  | "cancelled"
  | "failed";

/**
 * How a page words a {@link DaemonActionError}: the language-pack key, never
 * what a command printed. Anything else (an older shell's prose, a code from a
 * newer one) reads as the generic failure. One map for every page that starts
 * the bots here — Settings ▸ Connections ▸ This computer, and the agent cards'
 * Connect a computer (client-shared/newAgentPanel.tsx).
 */
export function daemonErrorKey(code: string): string {
  switch (code) {
    case "unverified":
      return "desktop.action.unverified";
    case "timeout":
      return "desktop.action.error.timeout";
    case "cli_missing":
      return "desktop.action.error.cliMissing";
    case "unsupported":
      return "desktop.action.error.unsupported";
    // Another window is already starting or stopping it.
    case "busy":
      return "desktop.action.pending";
    case "foreign":
      return "thisComputer.foreign";
    default:
      return "desktop.action.error.failed";
  }
}

/**
 * A runtime login's state (mafold-types `SeatHealth`): `ok` · `exhausted` ·
 * `unauthenticated` · `rejected` · `unreachable` · `unknown` — a string, so a
 * newer cli's state this page hasn't heard of still arrives.
 */
export interface RuntimeHealth {
  state: string;
  /** When the cli last looked, epoch seconds. */
  checkedAt?: number;
  /** The windows a full plan has, most-occupied first (`resetsAt`: epoch seconds). */
  limits?: { kind: string; label?: string; percent?: number; resetsAt?: number }[];
}

/** One thing that needs a person on this computer (mafold-cli `machine::Issue`). */
export interface MachineIssue {
  /** `service_stopped` · `service_crash_loop` · `mafold_signed_out` ·
   *  `heartbeat_stale` · `runtime_missing` · `runtime_signed_out` ·
   *  `runtime_rejected` · `runtime_exhausted` · `bot_down` · `bot_crash_loop` ·
   *  `update_failing` — and whatever a newer cli adds. */
  code: string;
  scope: "machine" | "account" | "runtime" | "bot";
  /** The account, runtime, bot or version it is about. */
  subject?: string;
  /** The bots it keeps from answering. */
  bots?: string[];
  /** The logins it leaves this computer offline for. */
  accounts?: string[];
  /** Since when, epoch seconds, where that is known. */
  since?: number;
  /** `runtime_exhausted`: when it can be used again, epoch seconds. */
  until?: number;
}

/** mafold-cli's own updates, as `status --json` says them. */
export interface CliUpdate {
  /** `stable` · `dev` — a string, so a newer cli's channel still arrives. */
  channel: string;
  /** In effect: false while either the machine setting or the service keeps it off. */
  autoUpdate: boolean;
  /** The machine setting alone (`setAutoUpdate`), whatever the service does
   *  with it. Absent from an older cli or shell. */
  autoUpdateSetting?: boolean;
  /** A newer version than the one running, if one is offered. */
  available?: string;
  /** When a check last got an answer, epoch seconds. */
  checkedAt?: number;
  /** false: no mafold release is built for this computer — it can't update
   *  itself. Absent from an older shell. */
  supported?: boolean;
  /** Installing a newer version kept failing (twice or more in a row). */
  failed?: { version: string; error: string; since: number };
  /** A rollback's skip: automatic updates leave `version` (and anything
   *  older) alone until a newer release is out. `at`: when it rolled back,
   *  epoch seconds. */
  skipped?: { version: string; at: number };
}

/**
 * Why checking for, installing, rolling back or setting up mafold-cli's own
 * updates didn't happen — or why it can't be said that it did. Each counts only
 * once this computer's status reads it back, never on what the cli printed.
 * The page words each; a code it doesn't know reads as `failed`.
 * - `unverified`: the cli said done, but the status doesn't read it back (the
 *   version didn't change, a rollback's skip isn't on disk, a setting didn't stick)
 * - `not_restarted`: in place on disk, but the supervisor here didn't restart
 *   onto it in time (it waits for the replies it is writing, up to 5 minutes)
 * - `timeout`: the cli didn't answer in time
 * - `cli_missing`: no mafold here
 * - `outdated`: the mafold here is from before this (update it first)
 * - `unsupported`: no mafold release is built for this computer
 * - `foreign`: the supervisor here isn't the shell's to manage (`DaemonStatus.foreign`)
 * - `busy`: the shell is already doing something to this computer
 * - `no_backup`: no earlier version is kept here to go back to
 * - `too_old`: the earlier version is from before rollbacks could stick — it
 *   would update itself straight back
 * - `changed`: the versions the person agreed to in the rollback dialog
 *   weren't the ones here any more (an update landed meanwhile) — nothing was
 *   done; ask again
 * - `cancelled`: the person said no in the dialog
 * - `failed` · `refused` (the shell turned the call away)
 */
export type CliUpdateError =
  | "unverified"
  | "not_restarted"
  | "timeout"
  | "cli_missing"
  | "outdated"
  | "unsupported"
  | "foreign"
  | "busy"
  | "no_backup"
  | "too_old"
  | "changed"
  | "cancelled"
  | "failed"
  | "refused";

/** `checkUpdate` / `setChannel` / `setAutoUpdate`: this computer's updates as
 *  its status reads back afterwards — a check once `checkedAt` shows it, a
 *  setting once it shows as set. `latest`: the newest release the feed offers
 *  on the channel (a check; `setChannel` checks the new one) — absent when the
 *  check didn't read back. */
export type CliUpdateResult = { ok: true; update: CliUpdate; latest?: string } | { ok: false; error: CliUpdateError; detail?: string };

/** `rollbackCheck`: going back to `to` would stick (`from` skipped until a
 *  newer release is out). No rollback to offer: `no_backup` / `too_old`, or
 *  the mafold here can't say (`outdated`). */
export type CliRollbackCheck = { ok: true; from: string; to: string } | { ok: false; error: CliUpdateError; detail?: string };

/**
 * `updateCli` / `rollback`: the mafold here is `version` now, read back from
 * this computer's status (`updated`: it changed — false: it already was the
 * newest). `supervisor`: `on_it` — the supervisor here runs it, read back
 * (after the replies it was writing) · `none` — nothing runs bots here now; they
 * start on it · `later` — the supervisor here still runs another version and
 * wasn't moved onto this one: it takes no restart requests (from before
 * them), didn't take this one, or nobody asked it (the version was already in
 * place). It moves when it restarts or updates itself; `cli.running` says.
 */
export type CliInstallResult =
  | { ok: true; version: string; updated: boolean; supervisor: "on_it" | "none" | "later" }
  | { ok: false; error: CliUpdateError; detail?: string };

/**
 * Why this computer wasn't handed to Mafold (`adopt`) — or why it can't be
 * said that it was. It counts only once this computer's own status reads back
 * as the shell's, never on what the cli printed. The page words each; a code
 * it doesn't know reads as `failed`.
 * Nothing was changed:
 * - `base_differs`: the bots here talk to another Mafold (a dev server, …) —
 *   handing them over would move them to this one
 * - `base_unknown`: a supervisor started by hand that doesn't say which Mafold
 *   it talks to, so handing it over could move its bots to another one
 * - `no_service_manager`: the system's service manager can't be reached from
 *   here, so the old service would only start again
 * - `inside_bot`: asked from inside a bot's own reply, which it would cut off
 * - `not_set_up`: nothing runs bots here — nothing to hand over (`enable`)
 * - `changed`: this computer wasn't what the person agreed to in the dialog any
 *   more (a bot added or gone, the update setting changed) — ask again
 * - `cancelled`: the person said no in the dialog
 * - `cli_missing` · `outdated` (the mafold here is from before handing over)
 *   · `busy` (the shell is already doing something to this computer) ·
 *   `refused` (the shell turned the call away)
 * - `failed` · `timeout` from `adoptCheck`, or from `adopt` before the move
 * Moved, but not all the way:
 * - `not_registered`: running on the shell's mafold, but not registered to
 *   start at login — it won't survive a restart of the computer
 * - `bots_not_back`: a bot isn't running again (`detail` names it)
 * - `unverified`: the cli said done, but this computer's status doesn't read
 *   back as the shell's, every bot running again, updates as the dialog said
 * May have changed — this computer's status says where it is:
 * - `failed` · `timeout` from the move itself: it removes the old service and
 *   stops its supervisor and bots before starting the new one, and a failure
 *   after that leaves them stopped (`detail`: how far it got)
 */
export type AdoptError =
  | "base_differs"
  | "base_unknown"
  | "no_service_manager"
  | "inside_bot"
  | "not_set_up"
  | "changed"
  | "cancelled"
  | "timeout"
  | "cli_missing"
  | "outdated"
  | "busy"
  | "failed"
  | "refused"
  | "not_registered"
  | "bots_not_back"
  | "unverified";

/**
 * `adoptCheck`: what handing this computer to Mafold would do; changes
 * nothing. `state`: `adoptable` — another mafold runs the bots here (`reasons`,
 * as {@link DaemonStatus.foreign}), and `adopt` moves them · `managed` — the
 * shell's already · `not_set_up` — nothing runs bots here (`enable`).
 * `bots`: every bot here, each restarted once; `busy`: those writing a reply
 * now, which `adopt` waits for (up to 5 minutes). `autoUpdate`: whether it
 * updates itself afterwards — this computer's setting; the old
 * `--no-auto-update` doesn't come along.
 */
export type AdoptCheck =
  | { ok: true; state: "adoptable" | "managed" | "not_set_up"; reasons: string[]; bots: string[]; busy: string[]; autoUpdate: boolean }
  | { ok: false; error: AdoptError; detail?: string };

/**
 * `adopt`: this computer is the shell's now, read back — its supervisor runs
 * the shell's mafold, every bot in `bots` runs again as a new process, and it
 * updates itself as `autoUpdate` says (what the dialog said). `adopted`: false
 * — it already was, nothing moved. `cut`: bots still writing a reply when the
 * 5 minutes ran out, cut off.
 */
export type AdoptResult =
  | { ok: true; adopted: boolean; bots: string[]; cut: string[]; autoUpdate: boolean }
  | { ok: false; error: AdoptError; detail?: string };

export type DaemonEnableResult =
  /** Approve this device code as the signed-in person (`auth/device/approve`). */
  | { userCode: string }
  /** Already signed in here; the shell carries on by itself. */
  | { ready: true }
  /** A {@link DaemonActionError} (an older shell sent prose); `detail` is for the log. */
  | { error: string; detail?: string };

/** `daemon.disable`: done once the status reads back stopped (or this person
 *  signed out); else a {@link DaemonActionError}. */
export interface DaemonDisableResult {
  ok: boolean;
  error?: string;
  detail?: string;
}

/**
 * Why a bot wasn't restarted — or why it can't be said that it was:
 * - `unverified`: asked, maybe done, but the new process couldn't be read back
 * - `unknown_bot`: no bot of that name runs on this computer
 * - `no_supervisor`: nothing runs bots here right now
 * - `supervisor_too_old`: the supervisor here takes no restart requests yet
 * - `outdated`: the mafold here has no `restart` at all
 * - `not_taken`: the supervisor didn't take the request (withdrawn, not done)
 * - `still_running`: the bot didn't stop, so it wasn't restarted
 * - `exited`: it started again and exited right away
 * - `not_yours`: the bot isn't the person's the page said it asks for
 * - `failed` · `refused` (the shell turned the call away)
 */
export type BotRestartError =
  | "unverified"
  | "unknown_bot"
  | "no_supervisor"
  | "supervisor_too_old"
  | "outdated"
  | "not_taken"
  | "still_running"
  | "exited"
  | "not_yours"
  | "failed"
  | "refused";

export type BotRestartResult =
  /** `interrupted`: replies it was writing; the new process picks them up. */
  | { ok: true; oldPid?: number; newPid: number; interrupted: number }
  | { ok: false; error: BotRestartError; detail?: string };

/**
 * Why signing a runtime in on this computer didn't happen — or why it can't be
 * said that it did (the page words each; a code it doesn't know reads as `failed`):
 * - `unverified`: the sign-in went through, but this computer's status still
 *   says the runtime needs signing in
 * - `unsupported`: not a runtime the shell signs in (only `claude-code`)
 * - `runtime_missing`: it isn't installed on this computer
 * - `outdated`: the mafold here has no `runtime login`
 * - `cli_missing`: no mafold here
 * - `no_link`: no sign-in link came
 * - `no_code`: no code came back in time
 * - `rejected`: the runtime refused the code
 * - `cancelled`: stopped before it finished (`runtimeLoginCancel`, another
 *   `runtimeLogin`, the app quitting)
 * - `not_started`: a code with no sign-in waiting for one
 * - `failed` · `refused` (the shell turned the call away)
 */
export type RuntimeLoginError =
  | "unverified"
  | "unsupported"
  | "runtime_missing"
  | "outdated"
  | "cli_missing"
  | "no_link"
  | "no_code"
  | "rejected"
  | "cancelled"
  | "not_started"
  | "failed"
  | "refused";

/** `runtimeLogin`: the sign-in page is open in the system browser (`opened`;
 *  false = it couldn't be, show `url`) and the runtime waits for the code. */
export type RuntimeLoginStart = { url: string; opened: boolean } | { error: RuntimeLoginError; detail?: string };

/** `runtimeLoginCode`: signed in, and this computer's status reads it back.
 *  `email`: who the login is now, where the runtime said. */
export type RuntimeLoginResult = { ok: true; email?: string } | { ok: false; error: RuntimeLoginError; detail?: string };

/**
 * Why a log wasn't read, a follow stopped, or no diagnostics file was written
 * (the page words each; a code it doesn't know reads as `failed`):
 * - `not_yours`: the bot isn't the person's the page said it asks for — or,
 *   for the supervisor's log, that person isn't signed in on this computer
 * - `unknown_bot`: no bot of that name runs on this computer
 * - `no_log`: nothing has been written to that log yet
 * - `outdated`: the mafold here has no `logs` / `diagnose`
 * - `cli_missing`: no mafold here
 * - `cancelled`: the person closed the save dialog
 * - `unverified`: the cli said it wrote the file, but it isn't there as said
 * - `replaced`: a newer follow took over (one at a time)
 * - `closed`: the window closed, or the page went away
 * - `failed` · `refused` (the shell turned the call away)
 */
export type LogError =
  | "not_yours"
  | "unknown_bot"
  | "no_log"
  | "outdated"
  | "cli_missing"
  | "cancelled"
  | "unverified"
  | "replaced"
  | "closed"
  | "failed"
  | "refused";

/** Lines of a log, oldest first. Each is at most 4000 characters (a longer one
 *  is cut, ending in `…`); `skipped`: older lines left out to keep it small. */
export type LogTail = { ok: true; lines: string[]; skipped?: number } | { ok: false; error: LogError; detail?: string };

/**
 * One frame of a followed log (`followLogs`): at most four a second, each at
 * most 64 KB. `skipped`: lines dropped because they came faster than that —
 * the oldest go first. `rotated`: the log moved aside (past 10 MB) and a fresh
 * one began. `end`: it stopped — `done` if the cli finished by itself — and no
 * frame comes after it.
 */
export interface LogFrame {
  lines?: string[];
  skipped?: number;
  rotated?: true;
  end?: LogError | "done";
}

/** `diagnose`: written where the person picked (`name`: the file's name), and
 *  read back there as big as the cli said. Nothing in it reaches the page. */
export type DiagnoseResult = { ok: true; name: string; bytes: number; masked: number } | { ok: false; error: LogError; detail?: string };

/** One file shared from another app, as bytes the page turns into a `File`. */
export interface HostShareFile {
  name: string;
  mime: string;
  bytes: Uint8Array;
}

/** What another app shared to Mafold. `skipped` counts the files left behind:
 *  past `MAX_SHARE_BYTES`, or gone by the time the shell read them. */
export interface HostShare {
  text: string;
  files: HostShareFile[];
  skipped: number;
}

/** `process-metrics`: one of the app's processes, as Settings ▸ Performance
 *  lists it. `kind`: the shell's own ("main"), the GPU's, a window's page (the
 *  main window, a conversation's, the Desk), a site on a tab, or a helper the
 *  system runs for it ("other"). `site`: a tab's site, nothing else. `cpu`:
 *  percent of one core since the last ask; `memoryKb`: its working set. */
export interface ProcessRow {
  pid: number;
  kind: "main" | "gpu" | "page" | "chat" | "desk" | "site" | "other";
  site?: string;
  /** A conversation's own window: that conversation, and the channel if it is one channel's. */
  conv?: string;
  channel?: string;
  cpu: number;
  memoryKb: number;
}

/** `process-metrics`: the processes at one moment of the shell's sampling. */
export interface ProcessSample {
  at: number;
  rows: ProcessRow[];
}
/** How often the shell samples its processes, and how many samples it keeps (an hour). */
export const PROCESS_SAMPLE_MS = 5000;
export const PROCESS_SAMPLES_KEPT = 720;

/** `perf-log`: how many days the log keeps (today counts), and the most it may
 *  take on disk — the oldest day goes first. */
export const PERF_LOG_DAYS = 7;
export const PERF_LOG_MAX_BYTES = 1024 ** 3;
/** `perf-log`: how often a window's page says where it is (and whenever it is
 *  shown, hidden, focused or left). */
export const PERF_PAGE_MS = 5000;

/** `perf-log`: animations running on a page, one row per name and element:
 *  `el` names the element as a selector would (tag#id.class[data-testid]),
 *  `n` how many such, `inf` whether it never ends, `ms` one iteration. */
export interface PerfAnim {
  name: string;
  el: string;
  n: number;
  inf: boolean;
  ms: number;
}

/** `perf-log`: one media send as the page timed it (perf.ts `SendTrace`), for
 *  the log's `snd` line. Sizes and step names only, never what was sent. */
export interface PerfSend {
  /** `photo 3.2 MB`, `2 files 14 MB`. */
  what: string;
  /** Wall clock of the tap. */
  at: number;
  /** What happened and when, ms after the tap. */
  steps: { name: string; ms: number }[];
  end?: "sent" | "failed";
}

/** `perf-log`: what a window's page says about itself. Ids only: which
 *  conversation and channel, never what is in them. */
export interface PerfPageState {
  /** The page's name for its window: "main", "desk", "chat:<conv>". */
  key: string;
  conv: string | null;
  channel: string | null;
  /** What else is open in it: an app or site page beside or over the chat,
   *  the Desk's page, an app over everything ("page:pane:site:x.com", "desk:2",
   *  "overlay:<app>"). */
  open: string[];
  /** document.visibilityState is "visible" (a covered or minimized window is not). */
  visible: boolean;
  focused: boolean;
  /** Replies still being written: in the open conversation, and in any the page has loaded. */
  liveHere: number;
  liveAll: number;
  anims: PerfAnim[];
  /** Frames and site tabs in view, by origin ("srcdoc" for a card's own document). */
  frames: { origin: string; n: number }[];
  /** Site tabs this page keeps (`<webview>`), in view or not. */
  webviews: number;
  /** Elements on the page, and the JavaScript heap (MB; null where unknown). */
  nodes: number;
  heapMb: number | null;
  /** Long animation frames since the last state: how many, their total and
   *  the worst (ms), and the script that ran longest in the worst. */
  loaf: { n: number; ms: number; worst: number; what?: string };
}

/** `perf-log`: the log as the main page shows it in Settings ▸ Performance. */
export interface PerfLogInfo {
  on: boolean;
  /** On disk, all days together. */
  bytes: number;
  days: number;
  /** The oldest kept day, as Date.now() at its start; null with nothing kept. */
  since: number | null;
}

export interface MafoldHost {
  readonly kind: "desktop";
  /** The shell's own version (not the web's). */
  readonly version: string;
  readonly os: HostOs;
  readonly caps: readonly HostCap[];
  /** In a conversation's own window (`chat-windows`): that conversation. */
  readonly soloChat?: string;
  /** In one channel's own window (`chat-channel-windows`): that channel, or
   *  `ALL_CHANNEL`. Absent in a window for the whole conversation. */
  readonly soloChannel?: string;
  /** In the Desk's own window (`desk-window`). */
  readonly desk?: true;

  setUnread(u: UnreadSummary): void;
  notify(n: HostNotification): void;
  /** http(s), mailto: and tel: only; anything else is dropped. */
  openExternal(url: string): void;
  /** `chat-windows` only — an older shell has no such method. Opens the
   *  conversation in its own window, or brings that window up. `dropped`: it was
   *  dragged out, the window lands under the cursor (the shell reads where).
   *  `channel` (`chat-channel-windows`): a window for that channel alone. */
  openChatWindow?(convId: string, dropped?: boolean, channel?: string, from?: PageRect): void;
  /** `chat-windows` only: see the cap. */
  closeChatWindow?(): void;
  /** `chat-window-return` only: see the cap. */
  returnChatWindow?(): void;
  /** `chat-window-fold` only: where that conversation's row is, asked by
   *  `on("chat-window-fold")`; null when it has none on screen. */
  foldChatWindowTo?(convId: string, rect: PageRect | null): void;
  /** `desk-window` only: see the cap. From the Desk's own window, `openDesk`
   *  is a tab there too. */
  openDesk?(open: DeskOpen): void;
  /** `desk-window` only: from the Desk's own window, it goes. */
  closeDesk?(): void;
  /** `desk-drawn` only: see the cap. Nothing when the Desk's window isn't open.
   *  `frame` (`desk-tabs`): which drawn Desk; `DESK_FRAME` when left out. */
  deskControl?(action: DeskAction, frame?: string): void;
  /** `desk-tabs` only: the drag layer up over the pointer's display, or away. */
  deskDrag?(action: DeskDragAction): void;
  /** `desk-tabs` only: what is under the pointer — a pointer event's
   *  `screenX`/`screenY`. Null before the drag layer is open. */
  deskPointer?(screenX: number, screenY: number): Promise<DeskPointer | null>;
  /** `open-app` only: the person's answer to `on("open-app")`. `always`
   *  (with `open`): this site opens such links from now on without asking. */
  answerOpenApp?(id: string, open: boolean, always: boolean): void;
  /** Open `authorizeUrl` in the system browser and resolve with what the
   *  provider sent back to `/app/link/callback`. `state` must carry
   *  `DESKTOP_STATE_PREFIX` — that prefix is how the callback page, running in
   *  the system browser, knows to hand the result to `mafold://link`. */
  oauth(authorizeUrl: string, state: string): Promise<OAuthResult>;
  /** `share-inbox`: the oldest share waiting, and it stops waiting; null when
   *  there is none. Asked on start too — a share can launch the app. */
  takeShare(): Promise<HostShare | null>;
  /** The page's language and the `desktop.*` strings it resolved. Used for the
   *  tray and menus only — never for a confirmation dialog. */
  setLocale(lang: string, strings: Record<string, string>): void;
  setAppearance(mode: Appearance): void;
  on(ev: "navigate", cb: (hash: string) => void): () => void;
  /** `share-inbox`: something arrived; `takeShare()` to get it. */
  on(ev: "share", cb: () => void): () => void;
  on(ev: "command", cb: (cmd: HostCommand) => void): () => void;
  on(ev: "resume", cb: () => void): () => void;
  on(ev: "daemon", cb: (s: DaemonStatus) => void): () => void;
  on(ev: "window", cb: (s: WindowState) => void): () => void;
  /** `notify-settings`: what the shell has seen changed. */
  on(ev: "notify-permission", cb: (p: NotifyPermission) => void): () => void;
  /** `update`: the state now (on subscribing), then every change. Listening
   *  takes the restart over: while the window is in front (shown, not
   *  minimised, focused) the shell posts no "ready" notification, and the
   *  tray's and the menu's "Restart to Update" arrive here with `ask` instead
   *  of restarting. So listen only while the page does offer the restart, and
   *  call the returned `off` once it no longer does — the shell hears that. */
  on(ev: "update", cb: (u: HostUpdate) => void): () => void;
  /** `site-tabs`: a link to open. While someone listens links come here;
   *  call the returned `off` and they go to the system browser again. */
  on(ev: "open-link", cb: (url: string) => void): () => void;
  /** `site-incognito`: a link an incognito tab opened: it stays incognito. */
  on(ev: "open-incognito-link", cb: (url: string) => void): () => void;
  /** `browser-profiles`: a link a profile's tab opened (`ProfileLink`). */
  on(ev: "open-profile-link", cb: (link: ProfileLink) => void): () => void;
  /** `browser-runs`: see `BrowserRunsEvent`. Listening opens the door to
   *  agents' programs; when nobody listens, it closes and every run stops. */
  on(ev: "browser-runs", cb: (e: BrowserRunsEvent) => void): () => void;
  /** `computer-runs`: see `ComputerRunsEvent`. Listening opens the door to
   *  agents on this computer; with nobody listening, every run stops. */
  on(ev: "computer-runs", cb: (e: ComputerRunsEvent) => void): () => void;
  /** `site-downloads`: a site tab's download began, moved or ended. */
  on(ev: "site-download", cb: (d: SiteDownload) => void): () => void;
  /** `site-logins`: a site tab's sign-in form (`SiteLoginEvent`). */
  on(ev: "site-login", cb: (e: SiteLoginEvent) => void): () => void;
  /** `chat-window-fold`: the conversations in windows of their own. */
  on(ev: "chat-windows", cb: (convIds: string[]) => void): () => void;
  /** `chat-window-fold`: a window is coming back; answer `foldChatWindowTo`. */
  on(ev: "chat-window-fold", cb: (convId: string) => void): () => void;
  /** `desk-window`, in the Desk's own window: one more thing for it. */
  on(ev: "desk-open", cb: (open: DeskOpen) => void): () => void;
  /** `desk-drawn`: the drawn Desk's window went full screen, came back, or
   *  was put away (`hidden`). */
  on(ev: "desk-window", cb: (s: WindowState) => void): () => void;
  /** `desk-drawn`: a shortcut pressed on one of the drawn Desk's sites. */
  on(ev: "desk-command", cb: (cmd: HostCommand) => void): () => void;
  /** `desk-tabs`: one drawn Desk's window (the kept one's too, beside
   *  `desk-window` and `desk-command`). */
  on(ev: "desk-event", cb: (e: DeskEvent) => void): () => void;
  /** `open-app`: a site on a tab asks to open another program. */
  on(ev: "open-app", cb: (ask: OpenAppAsk) => void): () => void;
  /** The page is (true) / is no longer (false) drawing the window's lights;
   *  the shell hides / shows the system's own accordingly. */
  setWindowControls(drawn: boolean): void;
  windowControl(action: WindowAction): void;
  /** `window-titlebar` only — check the cap; an older shell has no such
   *  method. Sent before `setWindowControls`, and again on every change. */
  setWindowLayout?(layout: WindowLayout): void;
  /** `window-corners` only — check the cap; an older shell has no such method.
   *  Says it on every load; the window changes at the shell's next launch.
   *  `shadow`: an older shell ignores it and only cuts. */
  setWindowCorners?(on: boolean, shadow?: boolean): void;
  /** `window-corner-now` only — check the cap; an older shell has no such
   *  method. Null ⇒ the window's own corner again. Corners of their own need
   *  desktop 0.1.35; an older shell takes them as null. */
  setWindowCorner?(radius: number | WindowCorners | null): void;
  /** `close-tab-key` only — check the cap; an older shell has no such method. */
  setCloseTabKey?(on: boolean): void;
  /** `site-tabs` only — check the cap; an older shell has no such method.
   *  Everything sites stored here, and what they were allowed. */
  clearSiteData?(): Promise<boolean>;
  /** `browser-runs` only — check the cap; an older shell has no such object. */
  browserRuns?: {
    /** The answer to an `open`: the new tab's `<webview>`
     *  (`getWebContentsId()`), or null. Only a tab made after the ask is
     *  taken, in the profile asked for: one the person had is refused. */
    tab(ask: string, tab: number | null): void;
    /** The answer to a `row`. An older shell has no such method, and never asks. */
    row?(ask: string, row: BrowserRow): void;
    /** The answer to a `place`: who is signed in here, or null for nobody. The
     *  shell hands it to that one page of that one tab. An older shell has no
     *  such method, and never asks. */
    place?(ask: string, who: PlaceSession | null): void;
    /** Stop: the program ends at once. Its tabs stay, the person's. */
    stop(run: string): void;
    /** Take over (`you`) or Hand back (`agent`): while the person has a
     *  run's tabs, everything the program does in them waits. */
    control(run: string, to: "you" | "agent"): void;
  };
  /** `computer-runs` only — check the cap; an older shell has no such object. */
  computerRuns?: { face(agent: string, face: ComputerRunFace): void };
  /** `computer-access` only — check the cap; an older shell has no such object. */
  computerAccess?: {
    /** Which of the two are on for Mafold; null when that can't be told. */
    read(): Promise<ComputerGrants | null>;
    /** Have macOS list Mafold under the setting, and open it there. */
    open(which: keyof ComputerGrants): Promise<void>;
  };
  /** `site-freeze` only — check the cap; an older shell has no such method.
   *  `tab` is the site's `<webview>` (`getWebContentsId()`). False: not one of
   *  the page's site tabs, or it is gone. */
  freezeSite?(tab: number, frozen: boolean): Promise<boolean>;
  /** `site-rest` only — check the cap; an older shell has no such method.
   *  `tab` as in `freezeSite`; false for the same reasons. */
  restSite?(tab: number, unseen: boolean): Promise<boolean>;
  /** `process-metrics` only: see the cap. Empty when the shell can't tell. */
  processMetrics?(): Promise<ProcessRow[]>;
  /** `process-metrics` only: the shell's samples since launch, the last hour, oldest first. */
  processHistory?(): Promise<ProcessSample[]>;
  /** `perf-log` only: see the cap. `set`, `info` and `show` answer the main
   *  page alone; `state` any window's. */
  perfLog?: {
    set(on: boolean): void;
    state(s: PerfPageState): void;
    /** A finished media send (ops 12-18 「写进本地log」). A shell from before
     *  it has no such method. */
    send?(t: PerfSend): void;
    info(): Promise<PerfLogInfo | null>;
    show(): void;
  };
  /** `site-signin` only — check the cap; an older shell has no such method.
   *  Said on every load and every change; the last word holds. */
  setSiteSignIn?(s: SiteSignIn): void;
  /** `wechat-stickers` only — check the cap; an older shell has no such object. */
  wechat?: {
    /** The stickers WeChat keeps here, newest first, once the person said yes. */
    stickers(): Promise<WeChatStickersResult>;
    /** Their small pictures, in the order asked, at most WECHAT_THUMBS_MAX;
     *  null for one WeChat keeps none of. */
    thumbs(ids: string[]): Promise<(Uint8Array | null)[]>;
    /** One sticker whole: a GIF, PNG, JPEG or WebP, or WeChat's own `wxgf`. */
    read(id: string): Promise<Uint8Array | null>;
  };
  /** `browser-profiles` only — check the cap; an older shell has no such object. */
  browsers?: {
    /** Every Chrome and Safari profile on this computer, imported or not. */
    list(): Promise<BrowserProfile[]>;
    /** Why `list` had nothing of `browser`. Absent in a shell from before it. */
    whyNone?(browser: BrowserKind): Promise<BrowserNone>;
    /** The sites a profile holds logins for, most cookies first. Reading
     *  Chrome's asks the Keychain nothing: only names and counts. */
    sites(id: string): Promise<BrowserSitesResult>;
    /** Bring the profile's logins in, as they are now: every site, or only
     *  `sites`. Again = re-import (what changed since replaces what was). */
    import(id: string, sites?: string[]): Promise<BrowserImportResult>;
    /** Forget everything brought in from it, and the session itself. */
    forget(id: string): Promise<boolean>;
    /** Safari: System Settings ▸ Privacy & Security ▸ Full Disk Access. */
    openFullDiskAccess(): void;
  };
  /** `site-profiles` only — check the cap; an older shell has no such object. */
  profiles?: {
    /** Every profile, the default first. */
    list(): Promise<SiteProfileInfo[]>;
    /** A new profile with no logins; null if the name won't do. */
    create(name: string): Promise<SiteProfileInfo | null>;
    rename(id: string, name: string): Promise<boolean>;
    /** Delete a profile made here: its logins, pins and session. Never the default. */
    remove(id: string): Promise<boolean>;
    /** Bring a browser profile's logins into `id` (every site, or `sites`),
     *  and keep them in step from then on. Again = re-import. */
    import(id: string, source: string, sites?: string[]): Promise<BrowserImportResult>;
    /** Stop keeping `source` in step, and take out of `id` the logins that
     *  came from it and haven't changed here since. */
    unimport(id: string, source: string): Promise<boolean>;
    /** `site-logins`: bring a Chrome import's passwords in and keep them in
     *  step, or (`on` false) take them out. Absent in a shell from before it. */
    passwords?(id: string, source: string, on: boolean): Promise<BrowserPasswordsResult>;
    /** The profile's pins, in order: the whole list each time. */
    setPins(id: string, pins: ProfilePin[]): Promise<boolean>;
    /** The sites the profile holds something of (names and counts, never a
     *  value), most first. Absent in a shell from before it. */
    sites?(id: string): Promise<BrowserSite[]>;
  };
  /** `site-logins` only — check the cap; an older shell has no such object. */
  logins?: {
    keep(on: boolean): void;
    /** The login picked from an offer, into the form it was made for. */
    fill(offer: string, login: string): Promise<boolean>;
    /** The answer to a `save`. False: it couldn't be kept. */
    save(ask: string, answer: "save" | "no" | "never"): Promise<boolean>;
    /** A profile's logins, and the sites it never asks about. */
    list(profile: string): Promise<{ logins: SiteLogin[]; never: string[] }>;
    /** On screen in the shell's own dialog, after Touch ID or the Mac's
     *  password; false when that was refused. */
    show(profile: string, login: string): Promise<boolean>;
    remove(profile: string, login: string): Promise<boolean>;
    /** Ask about a `never` site again. */
    allow(profile: string, site: string): Promise<boolean>;
  };
  /** `site-history` only — check the cap; an older shell has no such object.
   *  `profile`: a profile's id, `DEFAULT_PROFILE` for the default. */
  history?: {
    keep(on: boolean): void;
    find(profile: string, typed: string): Promise<SiteFound>;
    /** Google's searches for what was typed; empty when it can't be asked. A
     *  newer ask ends this one. */
    suggest(typed: string): Promise<string[]>;
    /** An address box sent a tab of `profile` to `url`. */
    went(profile: string, url: string): void;
    /** Out of the history: the page, and with `site` the completion to its
     *  site too, until it is gone to again. */
    forget(profile: string, url: string, site?: boolean): Promise<void>;
  };
  autostart: {
    get(): Promise<boolean>;
    set(on: boolean): Promise<void>;
  };
  /** `download-files` only — check the cap; an older shell has no such object. */
  downloads?: {
    /** The token the file handed over as `blobUrl` became once it is saved;
     *  null if it didn't save (or nothing came of it in two minutes). */
    saved(blobUrl: string): Promise<string | null>;
    /** The file is still where it was saved (not moved or deleted). */
    exists(token: string): Promise<boolean>;
    /** Its folder, with it picked (Finder / Explorer). False: it isn't there. */
    show(token: string): Promise<boolean>;
    /** A copy where the person picks. False: cancelled, or it isn't there. */
    saveAs(token: string): Promise<boolean>;
    /** `open-files` only: open it in the program the system opens its kind
     *  with (`with`: after asking which). */
    open?(token: string, how?: "default" | "with"): Promise<OpenFileResult>;
    /** `site-downloads` only: stop one that is coming in. */
    cancel?(id: string): void;
    /** `site-downloads` only: try a failed one again, in the same row. */
    retry?(id: string): Promise<boolean>;
  };
  /** `notify-settings` only — check the cap; an older shell has no such object. */
  notifications?: {
    permission(): Promise<NotifyPermission>;
    /** Show a test notification, in the shell's own words, and resolve with
     *  what the system said to it (`unknown`: it said nothing in time). */
    test(): Promise<NotifyPermission>;
    /** The system's notification settings for this app. */
    openSettings(): void;
  };
  /** `update` only — check the cap; an older shell has no such object. */
  update?: {
    state(): Promise<HostUpdate>;
    /** Quit and restart into the downloaded version. `false` (and nothing
     *  happens) unless one is `ready`. */
    install(): Promise<boolean>;
    /** Ask the update feed now (at most once a minute; sooner just answers
     *  with the state) and resolve once it has answered. */
    check(): Promise<HostUpdate>;
    /** `update-lane` only. The release lane this computer updates from now on;
     *  a different one is asked at once. Leaving nightly keeps the version it
     *  has until stable passes it. */
    setLane?(lane: UpdateLane): void;
  };
  /** Run bots on this computer. `enable` / `disable` ask the person first in a
   *  native dialog the page cannot answer. */
  daemon: {
    status(): Promise<DaemonStatus>;
    /** `byDefault` (`daemon-default` only — check the cap; an older shell asks
     *  all the same): the app does it itself, so nothing is asked, and a
     *  computer where the person turned it off is left off (`cancelled`). */
    enable(username: string, opts?: { byDefault?: boolean }): Promise<DaemonEnableResult>;
    disable(username: string): Promise<DaemonDisableResult>;
    /** `bot-restart` only — check the cap; an older shell has no such method.
     *  Restart the bot `name` (as in `bots`); it counts once its new process
     *  is read back running. Interrupts the replies it is writing, which the
     *  new process picks up — no dialog first. `username`: who the page is
     *  signed in as — the bot has to be theirs (`not_yours`); an older shell
     *  ignores it. */
    restart?(name: string, username?: string): Promise<BotRestartResult>;
    /** `mafold-relogin` only. Sign `username` in again — someone signed in
     *  here whose login Mafold refused. Answers with a device code to approve
     *  as that person, like `enable`; the rest goes on as `task` step
     *  `relogin` (an error there, else `task: null` once read back). */
    relogin?(username: string): Promise<DaemonEnableResult>;
    /** `runtime-login` only. Start signing this computer's `runtime` in
     *  (`claude-code`): resolves once its sign-in page is out. */
    runtimeLogin?(runtime: string): Promise<RuntimeLoginStart>;
    /** `runtime-login` only. The Authentication Code the person copied from
     *  the sign-in page; resolves once signed in and read back. */
    runtimeLoginCode?(code: string): Promise<RuntimeLoginResult>;
    /** `runtime-login` only. Stop a sign-in that waits for its code. */
    runtimeLoginCancel?(): Promise<void>;
    /** `logs` only. The last `lines` (1–500) of `bot`'s log — one of the
     *  person's bots, as in `bots` — or, `null`, the supervisor's.
     *  `username`: who the page is signed in as (`not_yours`). */
    logs?(username: string, bot: string | null, lines: number): Promise<LogTail>;
    /** `logs` only. The last `lines`, then whatever gets written, to `cb` as
     *  frames until the returned function is called. One follow at a time: a
     *  newer one ends this (`replaced`). It also ends by itself when the
     *  window closes or the page goes (`closed`). */
    followLogs?(username: string, bot: string | null, lines: number, cb: (f: LogFrame) => void): () => void;
    /** `logs` only. Write a diagnostics file (mafold-cli's `diagnose`: this
     *  computer's status, its bots' settings and the end of each log, masked)
     *  where the person picks in the system's save dialog. */
    diagnose?(): Promise<DiagnoseResult>;
    /** `cli-update` only. Ask the release feed what is on offer now; installs nothing. */
    checkUpdate?(): Promise<CliUpdateResult>;
    /** `cli-update` only. Install the newest release (checksummed, the old one
     *  kept for a rollback). Resolves once the new version reads back on disk
     *  and — when the supervisor here takes restart requests — once it runs
     *  it, after the replies it is writing (up to 5 minutes). Meanwhile
     *  another install or rollback is `busy`. */
    updateCli?(): Promise<CliInstallResult>;
    /** `cli-update` only. Turn this computer's automatic updates on or off —
     *  a setting the supervisor reads; nothing is restarted. */
    setAutoUpdate?(on: boolean): Promise<CliUpdateResult>;
    /** `cli-update` only. Follow `stable` or `dev` releases from now on, and
     *  check what that channel offers; installs nothing. */
    setChannel?(channel: "stable" | "dev"): Promise<CliUpdateResult>;
    /** `cli-update` only. Is there an earlier version here to go back to that
     *  would stay? Offer `rollback` only when it says so. */
    rollbackCheck?(): Promise<CliRollbackCheck>;
    /** `cli-update` only. Go back to the earlier version, after asking the
     *  person in a native dialog; the version left is skipped until a newer
     *  one is out. Only the versions the dialog named (`changed` otherwise).
     *  Resolves like `updateCli`. */
    rollback?(): Promise<CliInstallResult>;
    /** `adopt` only. Could this computer be handed to Mafold, and what would
     *  that restart? Offer `adopt` only when it says `adoptable`. */
    adoptCheck?(): Promise<AdoptCheck>;
    /** `adopt` only. Hand this computer's bots to Mafold, after asking the
     *  person in a native dialog that names them: it waits for the replies
     *  being written (up to 5 minutes), restarts each bot once, and the
     *  service runs the shell's mafold from then on. Only what the dialog
     *  named (`changed` otherwise). Resolves once read back — minutes, while
     *  replies finish; meanwhile the shell is `busy`. */
    adopt?(): Promise<AdoptResult>;
  };
}

/** Prefix on an OAuth `state` started from the desktop shell. */
export const DESKTOP_STATE_PREFIX = "dsk_";

export const isDesktopState = (state: string): boolean => state.startsWith(DESKTOP_STATE_PREFIX);

/** The URL scheme the shell registers with the OS. */
export const DEEP_LINK_SCHEME = "mafold";

/** IPC channel names. Renderer → main unless noted. */
export const IPC = {
  setUnread: "mafold-host:set-unread",
  notify: "mafold-host:notify",
  notifyPermission: "mafold-host:notify-permission",
  notifyTest: "mafold-host:notify-test",
  notifySettings: "mafold-host:notify-settings",
  openExternal: "mafold-host:open-external",
  shareTake: "mafold-host:share-take",
  oauth: "mafold-host:oauth",
  setLocale: "mafold-host:set-locale",
  setAppearance: "mafold-host:set-appearance",
  autostartGet: "mafold-host:autostart-get",
  autostartSet: "mafold-host:autostart-set",
  /** The page started listening for an event name — a deep link that launched
   *  the app waits for this rather than arriving before anyone hears it. */
  subscribe: "mafold-host:subscribe",
  /** The page's last listener for an event name went away (the `off` its `on`
   *  returned) — the shell no longer counts on it: `update`'s restart from the
   *  tray and the menu goes back to restarting at once. */
  unsubscribe: "mafold-host:unsubscribe",
  daemonStatus: "mafold-host:daemon-status",
  daemonEnable: "mafold-host:daemon-enable",
  daemonDisable: "mafold-host:daemon-disable",
  daemonRestart: "mafold-host:daemon-restart",
  daemonRelogin: "mafold-host:daemon-relogin",
  runtimeLogin: "mafold-host:runtime-login",
  runtimeLoginCode: "mafold-host:runtime-login-code",
  runtimeLoginCancel: "mafold-host:runtime-login-cancel",
  daemonLogs: "mafold-host:daemon-logs",
  /** Start a follow; its frames come as the `logs` event, `{ id, ...LogFrame }`. */
  logsFollow: "mafold-host:logs-follow",
  logsStop: "mafold-host:logs-stop",
  diagnose: "mafold-host:diagnose",
  cliCheck: "mafold-host:cli-check",
  cliInstall: "mafold-host:cli-install",
  cliAutoUpdate: "mafold-host:cli-auto-update",
  cliChannel: "mafold-host:cli-channel",
  cliRollbackCheck: "mafold-host:cli-rollback-check",
  cliRollback: "mafold-host:cli-rollback",
  adoptCheck: "mafold-host:adopt-check",
  adopt: "mafold-host:adopt",
  setWindowControls: "mafold-host:set-window-controls",
  windowControl: "mafold-host:window-control",
  setWindowLayout: "mafold-host:set-window-layout",
  setWindowCorners: "mafold-host:set-window-corners",
  setWindowCorner: "mafold-host:set-window-corner",
  setCloseTabKey: "mafold-host:set-close-tab-key",
  updateState: "mafold-host:update-state",
  updateInstall: "mafold-host:update-install",
  updateCheck: "mafold-host:update-check",
  updateLane: "mafold-host:update-lane",
  siteDataClear: "mafold-host:site-data-clear",
  browserRunsTab: "mafold-host:browser-runs-tab",
  browserRunsRow: "mafold-host:browser-runs-row",
  browserRunsPlace: "mafold-host:browser-runs-place",
  browserRunsStop: "mafold-host:browser-runs-stop",
  browserRunsControl: "mafold-host:browser-runs-control",
  computerRunsFace: "mafold-host:computer-runs-face",
  computerAccessRead: "mafold-host:computer-access-read",
  computerAccessOpen: "mafold-host:computer-access-open",
  siteFreeze: "mafold-host:site-freeze",
  siteRest: "mafold-host:site-rest",
  wechatStickers: "mafold-host:wechat-stickers",
  wechatThumbs: "mafold-host:wechat-thumbs",
  wechatRead: "mafold-host:wechat-read",
  browsersList: "mafold-host:browsers-list",
  browsersWhyNone: "mafold-host:browsers-why-none",
  browsersSites: "mafold-host:browsers-sites",
  browsersImport: "mafold-host:browsers-import",
  browsersForget: "mafold-host:browsers-forget",
  browsersFullDiskAccess: "mafold-host:browsers-full-disk-access",
  profilesList: "mafold-host:profiles-list",
  profilesCreate: "mafold-host:profiles-create",
  profilesRename: "mafold-host:profiles-rename",
  profilesRemove: "mafold-host:profiles-remove",
  profilesImport: "mafold-host:profiles-import",
  profilesUnimport: "mafold-host:profiles-unimport",
  profilesSetPins: "mafold-host:profiles-set-pins",
  profilesSites: "mafold-host:profiles-sites",
  profilesPasswords: "mafold-host:profiles-passwords",
  loginsKeep: "mafold-host:logins-keep",
  loginsFill: "mafold-host:logins-fill",
  loginsSave: "mafold-host:logins-save",
  loginsList: "mafold-host:logins-list",
  loginsShow: "mafold-host:logins-show",
  loginsRemove: "mafold-host:logins-remove",
  loginsAllow: "mafold-host:logins-allow",
  /** Between a site's main frame (the sites' own preload) and the shell. */
  siteLogin: "mafold-host:site-login",
  siteLoginAsk: "mafold-host:site-login-ask",
  siteLoginFill: "mafold-host:site-login-fill",
  historyKeep: "mafold-host:history-keep",
  historyFind: "mafold-host:history-find",
  historySuggest: "mafold-host:history-suggest",
  historyWent: "mafold-host:history-went",
  historyForget: "mafold-host:history-forget",
  setSiteSignIn: "mafold-host:set-site-signin",
  /** A site's main frame, from the sites' own preload (sync): what to lend it. */
  siteSignInTake: "mafold-host:site-signin-take",
  openChatWindow: "mafold-host:open-chat-window",
  closeChatWindow: "mafold-host:close-chat-window",
  returnChatWindow: "mafold-host:return-chat-window",
  foldChatWindowTo: "mafold-host:fold-chat-window-to",
  openDesk: "mafold-host:open-desk",
  closeDesk: "mafold-host:close-desk",
  deskControl: "mafold-host:desk-control",
  deskDrag: "mafold-host:desk-drag",
  deskPointer: "mafold-host:desk-pointer",
  answerOpenApp: "mafold-host:answer-open-app",
  downloadsSaved: "mafold-host:downloads-saved",
  downloadsExists: "mafold-host:downloads-exists",
  downloadsShow: "mafold-host:downloads-show",
  downloadsSaveAs: "mafold-host:downloads-save-as",
  downloadsOpen: "mafold-host:downloads-open",
  downloadsCancel: "mafold-host:downloads-cancel",
  downloadsRetry: "mafold-host:downloads-retry",
  processMetrics: "mafold-host:process-metrics",
  processHistory: "mafold-host:process-history",
  perfLogSet: "mafold-host:perf-log-set",
  perfLogState: "mafold-host:perf-log-state",
  perfLogSend: "mafold-host:perf-log-send",
  perfLogInfo: "mafold-host:perf-log-info",
  perfLogShow: "mafold-host:perf-log-show",
  /** main → renderer */
  event: "mafold-host:event",
} as const;

/** The envelope of a main → renderer event. */
export interface HostEventEnvelope {
  name: HostEventName;
  payload?: string;
}

/** The longest hash a deep link may carry into the page. */
export const MAX_DEEP_LINK_HASH = 512;

/** The most one share carries into the page. It crosses IPC whole, and a single
 *  file past the API's upload limit (mafold-api `MAX_BYTES`) could not be sent. */
export const MAX_SHARE_BYTES = 500 * 1024 * 1024;
