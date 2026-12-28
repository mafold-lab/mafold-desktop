// The sites on the app page's tabs: `<webview>`s of the page (mafold-web
// components/SiteView.tsx), in a session of their own. The page draws them and
// the toolbar around them; what they may do is decided here, for the guests
// themselves, so nothing a site runs can talk its way past it. Who gets a
// `<webview>` at all, and what opens a tab, is security.ts.

import { app, dialog, session as electronSession, webContents as electronWebContents, type Session, type WebContents } from "electron";
import { join } from "node:path";

import { log, redact } from "./log";
import { appLinkScheme, decideSiteNavigation, NAMED_TO, originOf, shellUserAgent, siteAsks, sitePermission, siteQuestion, siteShortcut, siteUserAgent } from "./policy";
import { guardDownloads, guardPasskeyPicker } from "./security";
import type { Shell } from "./shell";
import { gaveMedia } from "./siteCalls";
import { SiteGrants } from "./siteGrants";
import { addProfileSession, siteSessionOf } from "./siteSessions";
import { lendToSession, registerSiteSignIn } from "./siteSignIn";
import { attachContextMenu } from "./contextMenu";
import { recordVisits } from "./siteHistory";
import { keepLogins } from "./browserProfiles/keep";
import { DEFAULT_PROFILE, PROFILE_PARTITION_PREFIX, profilePartition, SITE_INCOGNITO_PARTITION, SITE_PARTITION } from "../shared/desktopHost.generated";

let grants: SiteGrants | null = null;
/** What each of the sites' sessions keeps of the person's answers: the sites'
 *  own, incognito's (in memory), each profile's. */
const sessionGrants = new WeakMap<Session, SiteGrants>();

/** The answers kept for the session a site is in (openApp.ts). */
export const siteGrantsOf = (ses: Session): SiteGrants | null => sessionGrants.get(ses) ?? null;

/** Every site contents the app creates, and the sessions they share. */
export function guardSites(shell: Shell): void {
  grants = new SiteGrants(join(app.getPath("userData"), "site-permissions.json"));
  registerSiteSignIn(shell);
  guardSiteSession(shell, SITE_PARTITION, grants);
  guardIncognito(shell);
  app.on("web-contents-created", (_e, contents) => {
    if (contents.getType() === "webview") guardSite(contents, shell);
  });
}

/** Incognito tabs: the same guards, on a session held in memory, with answers
 *  that are never written down. It outlives its tabs unless told otherwise, so
 *  it is emptied here, when the last contents in it goes: a closed tab, a popup,
 *  a page that reloaded or died. The page keeps these tabs loaded for that
 *  (`liveSiteTabs`). */
function guardIncognito(shell: Shell): void {
  const said = new SiteGrants(null);
  const ses = guardSiteSession(shell, SITE_INCOGNITO_PARTITION, said);
  let open = 0;
  app.on("web-contents-created", (_e, contents) => {
    if (contents.session !== ses) return;
    open += 1;
    contents.once("destroyed", () => {
      open -= 1;
      if (open === 0) void forget(ses, said).catch((err: unknown) => log("incognito session not cleared:", String(err)));
    });
  });
}

/** A browser profile's session (cap `browser-profiles`): the sites' guards,
 *  put on before it holds anything and before any tab may show it, once. What
 *  the person lets a site do there is asked and kept there: a profile is
 *  someone's other self, and their answers in the sites' own session aren't
 *  theirs here. */
const profileGrants = new Map<string, SiteGrants>();

export function guardProfile(shell: Shell, profile: string): void {
  const partition = profilePartition(profile);
  if (profileGrants.has(partition)) return;
  const said = new SiteGrants(join(app.getPath("userData"), "profile-permissions", `${partition.slice(PROFILE_PARTITION_PREFIX.length)}.json`));
  profileGrants.set(partition, said);
  addProfileSession(partition, profile, guardSiteSession(shell, partition, said));
}

/** Everything a profile's session holds, and what its sites were allowed.
 *  Its guards stay: the session lives as long as the app does. */
export async function forgetProfile(profile: string): Promise<void> {
  const partition = profilePartition(profile);
  await forget(electronSession.fromPartition(partition), profileGrants.get(partition) ?? null);
}

/** What the tag's methods would let the page do to a site, past showing it.
 *  They run here, on this object (Electron's guest-view manager), and the app
 *  uses none of them. The page isn't the only code in the page: a card runs in
 *  its realm (mafold-web cards/loader.ts), and a site can be someone's signed-in
 *  account. So nothing in the page can read a site, or act in it. */
const SEALED = [
  "executeJavaScript",
  "executeJavaScriptInIsolatedWorld",
  "insertCSS",
  "insertText",
  "capturePage",
  "printToPDF",
  "print",
  "send",
  "sendToFrame",
  "sendInputEvent",
  "openDevTools",
  "inspectElement",
  "inspectSharedWorker",
  "inspectServiceWorker",
  "findInPage",
  "setUserAgent",
] as const;

/** A site on a tab of the main window's page, or nothing. `tab` is the page's
 *  word (a `<webview>`'s `getWebContentsId()`), so it is checked: a guest of
 *  the page itself, in one of the sites' sessions, a profile's among them
 *  (siteFreeze.ts). */
export function pageSite(shell: Shell, tab: number): WebContents | null {
  const c = electronWebContents.fromId(tab);
  if (!c || c.isDestroyed() || c.getType() !== "webview") return null;
  const page = shell.page;
  if (!page || page.isDestroyed() || c.hostWebContents !== page) return null;
  return siteSessionOf(c.session) ? c : null;
}

/** The sealed methods as Electron made them, for the shell's own use: a browser run
 *  (browserRuns/pageApi.ts). Never handed to the page. */
export function unsealed(contents: WebContents): Pick<WebContents, (typeof SEALED)[number]> {
  const real = Object.getPrototypeOf(contents) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const method of SEALED) out[method] = (real[method] as (...a: unknown[]) => unknown).bind(contents);
  return out as unknown as Pick<WebContents, (typeof SEALED)[number]>;
}

function seal(contents: WebContents): void {
  const refused = () => Promise.reject(new Error("not for a site"));
  const own = contents as unknown as Record<string, unknown>;
  for (const method of SEALED) own[method] = refused;
  // The page goes on choosing where a tab goes: the web, by the same rule as
  // the site itself. `javascript:` here would be `executeJavaScript`.
  const load = contents.loadURL.bind(contents);
  contents.loadURL = (url, options) => (decideSiteNavigation(url) === "allow" ? load(url, options) : refused());
}

function guardSite(contents: WebContents, shell: Shell): void {
  seal(contents);
  const go = (e: Electron.Event, url: string) => {
    const decision = decideSiteNavigation(url);
    if (decision === "allow") return;
    e.preventDefault();
    if (decision === "external") shell.openExternal(url, "site");
    else if (decision === "app") shell.openApps?.ask(contents, url, "site");
    else log("refused site navigation:", redact(url));
  };
  contents.on("will-navigate", (e) => go(e, e.url));
  contents.on("will-redirect", (e) => {
    if (e.isMainFrame) go(e, e.url);
  });

  // A load the person started from outside the site — the address they typed,
  // a link they tapped in Mafold, back, reload — lets it ask to open another
  // program as it lands, as in Chrome: t.me/durov sends itself to `tg:` and
  // should ask "Open Telegram?" (ops 12-02). The site's own navigations name
  // an initiator.
  contents.on("did-start-navigation", (e) => {
    if (e.isMainFrame && !e.isSameDocument && !e.initiator) shell.siteLoads.saw(contents, Date.now());
  });

  // In every frame of the site, cross-origin ones included: both of these come
  // before the frame gets the event.
  contents.on("before-mouse-event", (_e, mouse) => {
    if (mouse.type === "mouseDown") {
      shell.siteActs.saw(contents, Date.now());
    }
  });
  contents.on("before-input-event", (e, input) => {
    if (input.type === "keyDown") {
      shell.siteActs.saw(contents, Date.now());
    }
    const key = siteShortcut(input, process.platform === "darwin");
    if (!key) return;
    e.preventDefault();
    if (key === "devtools") {
      if (!input.isAutoRepeat) toggleDevTools(contents);
    } else if (key === "close-tab" || key === "focus-address" || key === "new-incognito") shell.siteCommand(contents, key);
    else if (key === "back" && contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
    else if (key === "forward" && contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward();
  });

  // Its profile's history, never an incognito tab's.
  const at = siteSessionOf(contents.session);
  if (shell.history && at && at.partition !== SITE_INCOGNITO_PARTITION) {
    recordVisits(contents, shell.history, at.profile ?? DEFAULT_PROFILE, () => !!shell.browserRuns?.holds(contents));
  }

  guardDevTools(contents, shell);
  attachContextMenu(contents, shell, (x, y) => inspect(contents, x, y));
}

/** DevTools on a site, in a window of its own (ops 12-27). The person's alone:
 *  from the site's menu and its key, both the shell's. The tag's own way in
 *  stays sealed, so neither the page nor a card in it can open them. */
function openDevTools(contents: WebContents): void {
  unsealed(contents).openDevTools({ mode: "detach", activate: true });
}

function toggleDevTools(contents: WebContents): void {
  if (contents.isDevToolsOpened()) contents.closeDevTools();
  else openDevTools(contents);
}

/** …at what is under the pointer. */
function inspect(contents: WebContents, x: number, y: number): void {
  openDevTools(contents);
  unsealed(contents).inspectElement(x, y);
}

/** `siteShortcut`'s "devtools", in the page of the DevTools: their own
 *  `closeWindow`, the one their front end has. */
const closeOnKey = (mac: boolean) => `addEventListener("keydown", (e) => {
  const mine = ${mac}
    ? e.metaKey && e.altKey && !e.ctrlKey && !e.shiftKey && e.code === "KeyI"
    : (e.key === "F12" && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) || (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === "KeyI");
  if (!mine || e.repeat) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  InspectorFrontendHost.closeWindow();
}, true); undefined`;

function guardDevTools(contents: WebContents, shell: Shell): void {
  // The key that opened them closes them, pressed in their window too. Electron
  // gives their page no `before-input-event`, so the page itself listens.
  contents.on("devtools-opened", () => {
    contents.devToolsWebContents?.executeJavaScript(closeOnKey(process.platform === "darwin")).catch((err: unknown) => log("DevTools key not set:", String(err)));
  });
  // A link pressed in them, or a request's "Open in new tab": where a link of
  // the site itself would go.
  contents.on("devtools-open-url", (_e, url) => {
    if (!/^https?:/i.test(url)) return log("refused DevTools link:", redact(url));
    if (shell.isSubscribed("open-link")) shell.openTab(url, contents);
    else shell.openExternal(url, "devtools");
  });
}

/** ⌘W pressed in one of our own pages — or in a frame of it, whose keys the
 *  page never hears — while `tab` says a tab is what it shows: `close`, before
 *  the page and the menu's Close get it. Held down, it closes one. */
export function closeTabOnKey(contents: WebContents, tab: () => boolean, close: () => void): void {
  contents.on("before-input-event", (e, input) => {
    if (siteShortcut(input, process.platform === "darwin") !== "close-tab" || !tab()) return;
    e.preventDefault();
    if (!input.isAutoRepeat) close();
  });
}

function guardSiteSession(shell: Shell, partition: string, saved: SiteGrants): Session {
  const ses = electronSession.fromPartition(partition);
  sessionGrants.set(ses, saved);
  ses.setUserAgent(siteUserAgent(ses.getUserAgent()));
  // A session has one such listener: whatever else is to change a header of a
  // site's request goes in here.
  const named = shellUserAgent(ses.getUserAgent(), shell.version);
  ses.webRequest.onBeforeSendHeaders({ urls: NAMED_TO }, ({ requestHeaders }, callback) => callback({ requestHeaders: { ...requestHeaders, "User-Agent": named } }));

  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const d = details as { requestingUrl?: string; mediaTypes?: string[]; externalURL?: string };
    // A frame inside the site sent the person to another program (its top
    // document's own links stop at `will-navigate`): asked about the same way,
    // and opened by the shell if at all, never by Chromium here.
    if (permission === "openExternal" && wc && d.externalURL && appLinkScheme(d.externalURL)) {
      shell.openApps?.ask(wc, d.externalURL, "site-frame", d.requestingUrl);
      return callback(false);
    }
    const decision = sitePermission(permission);
    if (decision !== "ask") return callback(decision === "allow");
    const origin = originOf(d.requestingUrl ?? wc.getURL());
    const asks = siteAsks(permission, d.mediaTypes);
    if (!origin || !asks.length) return callback(false);
    void ask(shell, saved, origin, asks).then((ok) => {
      // Before the site hears yes: from there it may be a call (siteRest.ts).
      if (ok && permission === "media" && wc) gaveMedia(wc);
      callback(ok);
    });
  });

  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) => {
    const decision = sitePermission(permission);
    if (decision !== "ask") return decision === "allow";
    const origin = originOf(requestingOrigin);
    const type = (details as { mediaType?: string }).mediaType;
    const asks = siteAsks(permission, type ? [type] : undefined);
    return !!origin && asks.length > 0 && asks.every((a) => saved.get(origin, a) === true);
  });

  guardPasskeyPicker(ses, shell);
  guardDownloads(ses, shell, false, { incognito: partition === SITE_INCOGNITO_PARTITION });
  lendToSession(ses, partition);
  if (partition !== SITE_INCOGNITO_PARTITION) keepLogins(ses);
  return ses;
}

/** What the person has said about `asks` on this site, or what they say now:
 *  one question per site and thing, in the shell's own words. */
async function ask(shell: Shell, saved: SiteGrants, origin: string, asks: string[]): Promise<boolean> {
  const known = asks.map((a) => saved.get(origin, a));
  if (known.includes(false)) return false;
  const open = asks.filter((_a, i) => known[i] === undefined);
  if (!open.length) return true;
  const key = `${origin} ${open.join("+")}`;
  const held = saved.asking.get(key);
  if (held) return held;
  const question = (async () => {
    const f = (k: string, vars?: Record<string, string>) => shell.strings.frozen(k, vars);
    const options = {
      type: "question" as const,
      message: f(siteQuestion(open), { site: new URL(origin).host }),
      buttons: [f("desktop.site.allow"), f("desktop.site.block")],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    };
    const win = shell.window;
    const r = await (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
    const allowed = r.response === 0;
    for (const a of open) saved.set(origin, a, allowed);
    return allowed;
  })()
    .catch((err: unknown) => {
      log("site permission question failed:", String(err));
      return false;
    })
    .finally(() => saved.asking.delete(key));
  saved.asking.set(key, question);
  return question;
}

async function forget(ses: Session, saved: SiteGrants | null): Promise<void> {
  await ses.clearStorageData();
  await ses.clearCache();
  await ses.clearAuthCache();
  saved?.clear();
}

/** Settings ▸ forget what sites stored here, and what they were allowed. */
export async function clearSiteData(): Promise<boolean> {
  await forget(electronSession.fromPartition(SITE_PARTITION), grants);
  return true;
}

