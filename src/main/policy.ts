// What the window may do: navigate, open windows, download, ask for
// permissions. Pure functions over URLs and origins, so every rule here is
// unit-tested without Electron (test/policy.spec.ts); `security.ts` wires them
// to the events.

import type { ShellConfig } from "./config";
import { DEEP_LINK_SCHEME, PROFILE_PARTITION_PREFIX, SITE_INCOGNITO_PARTITION, SITE_PARTITION } from "../shared/desktopHost.generated";

type Origins = Pick<ShellConfig, "webOrigin" | "apiOrigin">;

const parse = (raw: string): URL | null => {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
};

/** Schemes the system may open for us. Everything else (file:, javascript:,
 *  custom app schemes that would launch another program) is refused. */
const EXTERNAL_PROTOCOLS = new Set(["https:", "http:", "mailto:", "tel:"]);

export const isExternalUrl = (raw: string): boolean => {
  const u = parse(raw);
  return !!u && EXTERNAL_PROTOCOLS.has(u.protocol);
};

/** Schemes no site may send the person to, whatever program says it takes
 *  them: the browser's own insides, files on this computer, script, and
 *  Mafold's own (`mafold:`, and anything named for it). With them, the ones
 *  Chrome refuses to hand to another program (its ExternalProtocolHandler) and
 *  the Windows ones that have been used to run code from a link. */
const NEVER_APP = new Set([
  "file",
  "filesystem",
  "javascript",
  "vbscript",
  "data",
  "blob",
  "about",
  "chrome",
  "chrome-extension",
  "chrome-untrusted",
  "chrome-search",
  "chrome-error",
  "devtools",
  "view-source",
  "isolated-app",
  "ws",
  "wss",
  "ftp",
  "afp",
  "disk",
  "disks",
  "hcp",
  "ie.http",
  "ms-help",
  "nntp",
  "res",
  "shell",
  "vnd.ms.radio",
  "ms-msdt",
  "ms-officecmd",
  "search",
  "search-ms",
  "jar",
  "intent",
]);

/** The scheme of a link to another program on this computer — `tg:`,
 *  `zoommtg:`, `slack:`, `vscode:` — which a site may ask to open (Chrome's
 *  "Open Telegram?", ops 12-01): lower-case, without the colon. Null for the
 *  web, mail and phone (they go as they always did), for what never opens
 *  (`NEVER_APP`), and for a one-letter scheme, which is a Windows drive. */
export function appLinkScheme(raw: string): string | null {
  const u = parse(raw);
  if (!u || EXTERNAL_PROTOCOLS.has(u.protocol)) return null;
  const s = u.protocol.slice(0, -1).toLowerCase();
  if (s.length < 2 || !/^[a-z][a-z0-9+.-]*$/.test(s) || NEVER_APP.has(s) || s.startsWith(DEEP_LINK_SCHEME)) return null;
  return s;
}

/** Where "Always allow" is kept among a site's answers (siteGrants.ts): one
 *  word per scheme, beside its camera and microphone. */
export const appLinkGrant = (scheme: string): string => `app:${scheme}`;

/** The program's name as the person knows it: what the system calls the
 *  handler, without a bundle's or a program file's ending. */
export const appName = (raw: string): string =>
  raw
    .trim()
    .replace(/\.(app|exe)$/i, "")
    .trim()
    .slice(0, 64);

export interface AppLinkAsk {
  /** The site's origin, the one asking. Only a site on the web asks. */
  site: string | null;
  /** The program the system would open; empty when it has none. */
  app: string;
  /** The person pressed or typed in the site just now, or just opened it —
   *  Chrome's user gesture (shell.ts `siteActs`, `siteLoads`). A site can't
   *  launch a program by itself. */
  touched: boolean;
  /** The person said "Always allow" for this site and scheme. */
  always: boolean;
  /** Someone draws the question: the page whose tab it is listens (`open-app`). */
  asker: boolean;
}

/** What becomes of a site's link to another program. Nothing opens it when
 *  nothing would (no program, Linux): no question about nothing. */
export function decideAppLink(a: AppLinkAsk): "open" | "ask" | "refuse" {
  const site = a.site ? parse(a.site) : null;
  if (!site || (site.protocol !== "https:" && site.protocol !== "http:")) return "refuse";
  if (!a.touched || !a.app) return "refuse";
  if (a.always) return "open";
  return a.asker ? "ask" : "refuse";
}

/** A file download from the api: `<api>/download/<id>` answers with
 *  `Content-Disposition: attachment`, and the web links to it as a plain
 *  same-tab `<a href>` (mafold-web lib/session.ts `downloadURL`). */
export const isApiDownload = (raw: string, o: Origins): boolean => {
  const u = parse(raw);
  return !!u && u.origin === o.apiOrigin && u.pathname.startsWith("/download/");
};

export type NavDecision = "allow" | "download" | "tab" | "external" | "deny";

/** A top-level navigation of the main window. `tabs`: the page takes links as
 *  tabs. Then the page being sent off to the web is one more link: a plain `<a
 *  href>`, and the checkout, which has no window of its own to go to here
 *  (`about:blank` isn't a link, below; mafold-web cards/payStore.ts). */
export function decideNavigation(raw: string, o: Origins, tabs = false): NavDecision {
  const u = parse(raw);
  if (!u) return "deny";
  if (u.origin === o.webOrigin) return "allow";
  if (isApiDownload(raw, o)) return "download";
  if (tabs && (u.protocol === "https:" || u.protocol === "http:")) return "tab";
  if (EXTERNAL_PROTOCOLS.has(u.protocol)) return "external";
  return "deny";
}

/** `app`: a site's link to another program, asked about (`decideAppLink`). */
export type OpenDecision = "tab" | "external" | "child" | "app" | "deny";

/** How the opening was asked for (Electron's `details`) and what can take it. */
export interface OpenWay {
  disposition: string;
  features: string;
  frameName: string;
  /** Asked by a site on a tab: a third party, whatever referrer it sent. */
  site: boolean;
  /** The page takes links as tabs: it listens to `open-link`. */
  tabs: boolean;
}

const NOT_TAKEN: OpenWay = { disposition: "foreground-tab", features: "", frameName: "", site: false, tabs: false };

/**
 * A `window.open` / `target=_blank` from anywhere in the main window.
 *
 * A link goes to a tab when the page takes them: a ⌘/Ctrl-click
 * (`background-tab`) or a shift-click (`new-window`, no size) is the way to the
 * system browser.
 *
 * The opener is known only by the referrer it sent:
 *  - our own page (or no referrer: HTML cards are `no-referrer` srcdoc frames)
 *    ⇒ a tab or the system browser, whatever size it asks for. The page's own
 *    OAuth no longer opens popups here (`oauth-external`), so nothing of ours
 *    needs a window it can script.
 *  - a third-party page (a webview mini-app, `allow-popups-to-escape-sandbox`;
 *    a site on a tab) ⇒ a plain child window for a popup with a size or a name:
 *    a sign-in talks back through `window.opener`, which a tab or the system
 *    browser would cut. The child never gets the bridge: the preload only
 *    exposes it on the web origin, and the main process only answers the main
 *    window's main frame.
 *  - a site opening a blank window, to point it somewhere once it knows where
 *    (`window.open("")`: Firebase's sign-in, PayPal's button) ⇒ that child
 *    window too. Refused, the sign-in just wouldn't start.
 */
export function decideWindowOpen(raw: string, referrer: string, o: Origins, way: OpenWay = NOT_TAKEN): OpenDecision {
  if (raw === "about:blank" && way.site) return "child";
  const u = parse(raw);
  if (way.site && appLinkScheme(raw)) return "app";
  if (!u || !EXTERNAL_PROTOCOLS.has(u.protocol)) return "deny";
  if (u.protocol !== "https:" && u.protocol !== "http:") return "external";
  const from = parse(referrer);
  const thirdParty = way.site || (!!from && (from.protocol === "https:" || from.protocol === "http:") && from.origin !== o.webOrigin);
  const popup = (way.disposition === "new-window" && !!way.features) || !!way.frameName;
  if (thirdParty && (popup || (!way.tabs && !way.site))) return "child";
  return way.tabs && (popup || way.disposition === "foreground-tab") ? "tab" : "external";
}

/** A site on a tab going somewhere by itself: the web, and mailto/tel to the
 *  system. Another program only by asking the person (`app`, `decideAppLink`);
 *  nothing else. */
export function decideSiteNavigation(raw: string): "allow" | "external" | "app" | "deny" {
  const u = parse(raw);
  if (!u) return "deny";
  if (u.protocol === "https:" || u.protocol === "http:" || raw === "about:blank") return "allow";
  if (EXTERNAL_PROTOCOLS.has(u.protocol)) return "external";
  return appLinkScheme(raw) ? "app" : "deny";
}

/** A `<webview>` may stand in one place: the page, on the web origin, showing
 *  a site from the web, in the sites' own partition (they never share the
 *  Mafold sign-in) or a browser profile's. `embedder`: the url of the
 *  top-level document asking. `imported`: whether a profile's partition is one
 *  the person brought in (and the shell guarded): any other name under the
 *  prefix is a session nobody looked after, and refused. */
export function mayAttachSite(
  embedder: string,
  params: { partition?: string; src?: string },
  o: Origins,
  imported: (partition: string) => boolean = () => false,
): boolean {
  if (parse(embedder)?.origin !== o.webOrigin) return false;
  const p = params.partition ?? "";
  const profile = p.startsWith(PROFILE_PARTITION_PREFIX) && p.length > PROFILE_PARTITION_PREFIX.length && imported(p);
  if (p !== SITE_PARTITION && p !== SITE_INCOGNITO_PARTITION && !profile) return false;
  const src = parse(params.src ?? "");
  return src?.protocol === "https:" || src?.protocol === "http:";
}

/** What a site's page runs with, whatever the tag asked for: nothing of the
 *  shell's. Plugins for the built-in PDF viewer. */
export function hardenSite(prefs: Record<string, unknown>): void {
  for (const k of ["preload", "preloadURL", "additionalArguments", "enableBlinkFeatures", "disableBlinkFeatures"]) delete prefs[k];
  Object.assign(prefs, {
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    nodeIntegrationInWorker: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    experimentalFeatures: false,
    plugins: true,
    disablePopups: false,
  });
}

/** The permissions the web origin's top frame may have, and the few any frame may. */
const MAIN_FRAME = new Set(["notifications", "media", "clipboard-sanitized-write", "fullscreen", "openExternal"]);
const ANY_FRAME = new Set(["clipboard-sanitized-write", "fullscreen"]);

export interface PermissionAsk {
  permission: string;
  requestingOrigin: string;
  isMainFrame: boolean;
  /** For `media`: what is being asked for. Only audio is ever granted (dictation). */
  mediaTypes?: readonly string[];
  /** For `openExternal`: where to. */
  externalURL?: string;
}

export function permissionAllowed(ask: PermissionAsk, o: Origins): boolean {
  const ours = parse(ask.requestingOrigin)?.origin === o.webOrigin;
  if (ours && ask.isMainFrame && MAIN_FRAME.has(ask.permission)) {
    if (ask.permission === "media") return !!ask.mediaTypes?.length && ask.mediaTypes.every((t) => t === "audio" || t === "video");
    if (ask.permission === "openExternal") return !!ask.externalURL && isExternalUrl(ask.externalURL);
    return true;
  }
  return ANY_FRAME.has(ask.permission);
}

/** What a site on a tab may have without asking, and what it must ask the
 *  person for. Nothing else: no notifications, no devices, no other programs. */
const SITE_FREE = new Set(["fullscreen", "clipboard-sanitized-write", "pointerLock", "mediaKeySystem"]);
const SITE_ASKED = new Set(["media", "geolocation", "clipboard-read"]);

export const sitePermission = (permission: string): "allow" | "ask" | "deny" =>
  SITE_FREE.has(permission) ? "allow" : SITE_ASKED.has(permission) ? "ask" : "deny";

/** What the person is being asked about, one word for each thing: a grant is
 *  kept under the word, a question ends in the words (`siteQuestion`). */
export function siteAsks(permission: string, mediaTypes?: readonly string[]): string[] {
  if (permission === "geolocation") return ["location"];
  if (permission === "clipboard-read") return ["clipboard"];
  if (permission !== "media") return [];
  return (mediaTypes ?? []).flatMap((t) => (t === "video" ? ["camera"] : t === "audio" ? ["microphone"] : []));
}

/** The key of the question about `asks`: the shell's own words, in the pack. */
export const siteQuestion = (asks: readonly string[]): string =>
  `desktop.site.ask.${[...asks].sort().map((a, i) => (i ? `And${a[0].toUpperCase()}${a.slice(1)}` : a)).join("")}`;

/** Keys pressed in a site never reach the page. These are the ones a tab owes
 *  the person: all but `back`, `forward` and `devtools` go to the page as
 *  commands. */
export type SiteKey = "close-tab" | "focus-address" | "new-incognito" | "back" | "forward" | "devtools";

export function siteShortcut(
  input: { type: string; key: string; code?: string; control: boolean; meta: boolean; alt: boolean; shift: boolean },
  mac: boolean,
): SiteKey | null {
  if (input.type !== "keyDown") return null;
  const mod = mac ? input.meta && !input.control : input.control && !input.meta;
  const key = input.key.toLowerCase();
  if (mod && !input.alt && input.shift && key === "n") return "new-incognito";
  if (mod && !input.alt && !input.shift) {
    if (key === "w") return "close-tab";
    if (key === "l") return "focus-address";
    if (mac && key === "[") return "back";
    if (mac && key === "]") return "forward";
  }
  // DevTools, as in Chrome: ⌥⌘I, or F12 and Ctrl+Shift+I. ⌥I types an accent on
  // a Mac, so the key is known by where it is, not by what it writes.
  if (mac ? mod && input.alt && !input.shift && input.code === "KeyI" : mod && !input.alt && input.shift && key === "i") return "devtools";
  if (!mac && key === "f12" && !input.control && !input.meta && !input.alt && !input.shift) return "devtools";
  const altOnly = input.alt && !input.control && !input.meta && !input.shift;
  if (!mac && altOnly && key === "arrowleft") return "back";
  if (!mac && altOnly && key === "arrowright") return "forward";
  return null;
}

/** Chromium's own user agent, without the `Electron/…` and app-name tokens: what
 *  a site on a tab sees. Some sign-ins refuse a browser that says it is an app. */
export const siteUserAgent = (chromiumUa: string): string =>
  chromiumUa
    .replace(/\s+Electron\/\S+/g, "")
    .replace(/\s+(MafoldDesktop|Mafold|mafold-desktop)\/\S+/gi, "")
    .trim();

/**
 * The user agent the shell presents: Chromium's own, minus the `Electron/…`
 * and app-name tokens, plus `MafoldDesktop/<version>`. Sites (and Cloudflare in
 * front of ours) see the browser engine it really is; the api names the session
 * "Mafold Desktop on macOS" from the last token (store.rs `name_from_ua`).
 */
export function shellUserAgent(chromiumUa: string, version: string): string {
  return `${siteUserAgent(chromiumUa)} MafoldDesktop/${version}`;
}

/**
 * Where a site's request goes out under the app's own name (`shellUserAgent`)
 * and not `siteUserAgent`'s: Google's sign-in, and nothing else. Google refuses
 * an Electron app that says it is plain Chrome there ("This browser or app may
 * not be secure"), and lets one through that says what it is.
 */
export const NAMED_TO = ["https://accounts.google.com/*"];

/** The page's own origin, or null for anything that is not a URL we can name. */
export const originOf = (raw: string): string | null => parse(raw)?.origin ?? null;
