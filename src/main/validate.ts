// Everything the page sends over the bridge is untrusted input — the page runs
// third-party card code in its own realm (mafold-web cards/loader.ts). Each
// payload is reduced to exactly the shape the shell uses, with every string
// clipped, before anything native sees it. Pure, so test/validate.spec.ts
// covers it without Electron.

import { ALL_CHANNEL, WECHAT_THUMBS_MAX, type BrowserRow, type BrowserRowTab, DEFAULT_PROFILE, DESK_ACTIONS, DESK_FRAME, isDeskFrame, type DeskDragAction, MAX_PROFILE_PINS, type ProfilePin, HOST_COMMANDS, MAX_DESK_OPEN, WINDOW_ACTIONS, WINDOW_CORNER, WINDOW_LAYOUTS, type WindowCorners, type Appearance, type ComputerRunFace, type DeskAction, type HostEventName, type HostNotification, type PageRect, type PlaceSession, type SiteSignIn, type UnreadSummary, type WindowAction, type WindowLayout } from "../shared/desktopHost.generated";
import { clip } from "./limits";

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TOP = 8;

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(Math.floor(v), 1_000_000)) : 0);

export const readConvId = (v: unknown): string | null => (typeof v === "string" && ID_RE.test(v) ? v : null);

/** `openChatWindow`'s channel: undefined is the whole conversation. */
export const readChatChannel = (v: unknown): string | undefined => (v === ALL_CHANNEL ? ALL_CHANNEL : (readConvId(v) ?? undefined));

export function readUnread(v: unknown): UnreadSummary | null {
  const o = obj(v);
  if (!o) return null;
  const top = Array.isArray(o.top) ? o.top : [];
  return {
    total: count(o.total),
    top: top
      .map(obj)
      .filter((e): e is Record<string, unknown> => !!e && typeof e.convId === "string" && ID_RE.test(e.convId))
      .slice(0, MAX_TOP)
      .map((e) => ({
        convId: e.convId as string,
        title: clip(e.title, 80) || "Mafold",
        preview: clip(e.preview, 120).replace(/\s+/g, " "),
        count: count(e.count),
      })),
  };
}

/** Two (already validated) summaries that would draw the same tray and badge. */
export const sameUnread = (a: UnreadSummary, b: UnreadSummary): boolean =>
  a.total === b.total &&
  a.top.length === b.top.length &&
  a.top.every((e, i) => {
    const f = b.top[i];
    return e.convId === f.convId && e.title === f.title && e.preview === f.preview && e.count === f.count;
  });

export function readNotification(v: unknown): HostNotification | null {
  const o = obj(v);
  if (!o || typeof o.convId !== "string" || !ID_RE.test(o.convId)) return null;
  const msgId = typeof o.msgId === "string" && ID_RE.test(o.msgId) ? o.msgId : undefined;
  const title = clip(o.title, 120);
  if (!title) return null;
  const channelId = readConvId(o.channelId) ?? undefined;
  return { convId: o.convId, msgId, channelId, title, body: clip(o.body, 400), silent: o.silent === true };
}

export const readAppearance = (v: unknown): Appearance | null => (v === "light" || v === "dark" || v === "system" ? v : null);

/** A row's box in the page (`chat-window-fold`): finite, on the page's scale. */
export const readPageRect = (v: unknown): PageRect | null => {
  if (!v || typeof v !== "object") return null;
  const { x, y, width, height } = v as Record<string, unknown>;
  const ok = (n: unknown, min: number): n is number => typeof n === "number" && Number.isFinite(n) && n >= min && n <= 100_000;
  return ok(x, -100_000) && ok(y, -100_000) && ok(width, 1) && ok(height, 1) ? { x, y, width, height } : null;
};

export const readEventName = (v: unknown): HostEventName | null =>
  v === "navigate" || v === "share" || v === "command" || v === "resume" || v === "daemon" || v === "window" || v === "notify-permission" || v === "update" || v === "logs" || v === "open-link" || v === "open-incognito-link" || v === "open-profile-link" || v === "browser-runs" || v === "computer-runs" || v === "chat-windows" || v === "chat-window-fold" || v === "desk-open" || v === "desk-window" || v === "desk-command" || v === "desk-event" || v === "open-app" || v === "site-download" || v === "site-login" ? v : null;

/** `openDesk`: the page's `DeskOpen`, as JSON — passed on as it came, once it
 *  is the shape and size of one. What the file tab holds is the Desk's page's
 *  to read; a site's link the Desk's sites guard like any other. */
export function readDeskOpen(v: unknown): string | null {
  if (typeof v !== "string" || v.length > MAX_DESK_OPEN) return null;
  try {
    const o = JSON.parse(v) as { kind?: unknown; url?: unknown; file?: unknown };
    if (o.kind === "site") return typeof o.url === "string" && o.url.length <= 8192 ? v : null;
    if (o.kind === "file") return !!o.file && typeof o.file === "object" && !Array.isArray(o.file) ? v : null;
    return null;
  } catch {
    return null;
  }
}

export const readWindowAction = (v: unknown): WindowAction | null =>
  typeof v === "string" && (WINDOW_ACTIONS as readonly string[]).includes(v) ? (v as WindowAction) : null;

export const readDeskAction = (v: unknown): DeskAction | null =>
  typeof v === "string" && (DESK_ACTIONS as readonly string[]).includes(v) ? (v as DeskAction) : null;

/** `deskControl`'s Desk (`desk-tabs`): one `deskFrame` names, the kept one
 *  when left out — what a page from before `desk-tabs` sends. */
export const readDeskFrame = (v: unknown): string | null => (v === undefined ? DESK_FRAME : typeof v === "string" && isDeskFrame(v) ? v : null);

export const readDeskDragAction = (v: unknown): DeskDragAction | null => (v === "show" || v === "hide" ? v : null);

/** `deskPointer`: a pointer event's `screenX` / `screenY` — finite, and on
 *  some screen a computer could have. */
export const readScreenPoint = (x: unknown, y: unknown): { x: number; y: number } | null => {
  const ok = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 1_000_000;
  return ok(x) && ok(y) ? { x, y } : null;
};

export const readWindowLayout = (v: unknown): WindowLayout | null =>
  typeof v === "string" && (WINDOW_LAYOUTS as readonly string[]).includes(v) ? (v as WindowLayout) : null;

/** A corner the page asks the window for (`window-corner-now`): whole points,
 *  from none to the list's own, one for all four or each its own (four the same
 *  are one); anything else is the list's again (null). */
export const readCornerRadius = (v: unknown): number | WindowCorners | null => {
  const ok = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= WINDOW_CORNER;
  if (ok(v)) return v;
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const { tl, tr, br, bl } = v as Record<string, unknown>;
  if (!ok(tl) || !ok(tr) || !ok(br) || !ok(bl)) return null;
  return tl === tr && tr === br && br === bl ? tl : { tl, tr, br, bl };
};

export const isHostCommand = (v: unknown): boolean => typeof v === "string" && (HOST_COMMANDS as readonly string[]).includes(v);

/** An authorization URL must be https — a provider's consent page, nothing local. */
export function readAuthorizeUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 8192) return null;
  try {
    return new URL(v).protocol === "https:" ? v : null;
  } catch {
    return null;
  }
}

export function readLocale(lang: unknown, strings: unknown): { lang: string; strings: Record<string, unknown> } | null {
  if (typeof lang !== "string" || !/^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8}){0,3}$/.test(lang)) return null;
  return { lang, strings: obj(strings) ?? {} };
}

// ── browser runs ────────────────────────────────────────────────────────────

/** A `<webview>`'s contents id. Which contents it is, and whether it is a site
 *  on the page, is the shell's to check (sites.ts pageSite). */
export const readTabId = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);

/** `freezeSite(tab, frozen)`, and `restSite(tab, unseen)`: a tab id and a yes
 *  or no, nothing else. */
export const readSiteFreeze = (tab: unknown, frozen: unknown): { tab: number; frozen: boolean } | null => {
  const t = readTabId(tab);
  return t && typeof frozen === "boolean" ? { tab: t, frozen } : null;
};

/** A grant id, as the shell made it (`crypto.randomUUID`); an `open-app`
 *  question's id too (openApp.ts). */
export const readGrantId = (v: unknown): string | null => (typeof v === "string" && ID_RE.test(v) ? v : null);

/** The agent the dialog names: a Mafold username (`owner:bot` for a bot). */
export const readAgentName = (v: unknown): string | null => (typeof v === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,63}$/.test(v) ? v : null);

/** A run, or an ask for a tab (`browser-runs`): ids the shell made. */
export const readRunId = (v: unknown): string | null => (typeof v === "string" && ID_RE.test(v) ? v : null);

/** The tabs open in the app, as the page says (`browser-runs`, a `row`'s
 *  answer): each field of the shape it has, nothing else, 500 at most. */
export function readBrowserRow(v: unknown): BrowserRow | null {
  const o = v as { tabs?: unknown; closed?: unknown } | null;
  if (!o || typeof o !== "object" || !Array.isArray(o.tabs) || !Number.isInteger(o.closed)) return null;
  const tabs = o.tabs.slice(0, 500).flatMap((t: unknown): BrowserRowTab[] => {
    if (!t || typeof t !== "object") return [];
    const r = t as Record<string, unknown>;
    const s = (k: string, max: number) => (typeof r[k] === "string" ? (r[k] as string).slice(0, max) : "");
    const kind = r.kind;
    if (!s("id", 200) || (kind !== "site" && kind !== "app" && kind !== "file")) return [];
    const tab: BrowserRowTab = { id: s("id", 200), kind, url: s("url", 2048), title: s("title", 300) };
    for (const k of ["by", "stack", "profile"] as const) if (s(k, 100)) tab[k] = s(k, 100);
    for (const k of ["active", "pinned", "incognito", "busy"] as const) if (r[k] === true) tab[k] = true;
    return [tab];
  });
  return { tabs, closed: o.closed as number };
}

/** What an agent looks like, for the bar (`computer-runs`): its name, an https
 *  picture, two colours. */
export function readRunFace(v: unknown): ComputerRunFace | null {
  const o = obj(v);
  if (!o || typeof o.name !== "string" || !o.name.trim()) return null;
  const colour = (c: unknown): c is string => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c);
  return {
    name: clip(o.name.trim(), 60),
    ...(typeof o.image === "string" && o.image.length <= 2000 && /^https:\/\//.test(o.image) ? { image: o.image } : null),
    ...(colour(o.accent) ? { accent: o.accent } : null),
    ...(colour(o.onAccent) ? { onAccent: o.onAccent } : null),
  };
}

/** Who has a run's tabs (`browser-runs`). */
export const readRunControl = (v: unknown): "you" | "agent" | null => (v === "you" || v === "agent" ? v : null);

// ── browser-profiles ────────────────────────────────────────────────────────

/** A profile's id, in the only shapes `browsers.list` makes: Chrome's own
 *  profile folders (`chrome:Default`, `chrome:Profile 3`) and Safari's
 *  (`safari:default`, `safari:<data store UUID>`). Nothing else reaches the
 *  file system as a folder name. */
export const readProfileId = (v: unknown): string | null =>
  typeof v === "string" && (/^chrome:(Default|Profile [1-9]\d{0,3})$/.test(v) || /^safari:(default|[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12})$/i.test(v))
    ? v
    : null;

// ── wechat-stickers ─────────────────────────────────────────────────────────

/** Stickers by the names the shell's list gave them (`w0`, `w1` …). */
export const readWeChatIds = (v: unknown): string[] | null =>
  Array.isArray(v) && v.length > 0 && v.length <= WECHAT_THUMBS_MAX && v.every((x) => typeof x === "string" && /^w\d{1,6}$/.test(x)) ? v : null;

// ── site-profiles ───────────────────────────────────────────────────────────

/** One of Mafold's profiles, in the only shapes there are: the default, and
 *  `p-` with 8 hex digits for one made here. */
export const readSiteProfileId = (v: unknown): string | null =>
  typeof v === "string" && (v === DEFAULT_PROFILE || /^p-[0-9a-f]{8}$/.test(v)) ? v : null;

/** A profile's name: a string the store trims and cuts (profiles.ts). */
export const readProfileName = (v: unknown): string | null => (typeof v === "string" && v.length <= 400 ? v : null);

/** `setPins`' list: each an http(s) link and its title, cut to size; at most
 *  `MAX_PROFILE_PINS`. Anything else refuses the whole call. */
export function readProfilePins(v: unknown): ProfilePin[] | null {
  if (!Array.isArray(v) || v.length > MAX_PROFILE_PINS) return null;
  const out: ProfilePin[] = [];
  for (const p of v) {
    const o = obj(p);
    if (!o || typeof o.url !== "string" || o.url.length > 4096 || typeof o.title !== "string") return null;
    let url: URL;
    try {
      url = new URL(o.url);
    } catch {
      return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    out.push({ url: url.href, title: o.title.slice(0, 300) });
  }
  return out;
}

/** The most sites one import may name. */
export const MAX_IMPORT_SITES = 2000;

/** `import(id, sites)`'s sites: undefined is every site; otherwise a list of
 *  site names (`github.com`), lower-cased, each at most once. Anything else —
 *  an empty list, a name that isn't a host — refuses the whole call. */
export function readImportSites(v: unknown): { sites?: string[] } | null {
  if (v === undefined) return {};
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_IMPORT_SITES) return null;
  const out = new Set<string>();
  for (const s of v) {
    if (typeof s !== "string" || s.length > 253 || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i.test(s)) return null;
    out.add(s.toLowerCase());
  }
  return { sites: [...out] };
}

// ── site-signin ─────────────────────────────────────────────────────────────

/** The most accounts one lend carries: the switcher's, with room. */
export const MAX_LENT_ACCOUNTS = 32;
const TOKEN_RE = /^[A-Za-z0-9_.:~+/=-]{8,512}$/;
const USERNAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,63}$/;

/** `browserRuns.place`'s word: who is signed in, whole, or nobody. */
export function readPlaceSession(v: unknown): PlaceSession | null {
  const a = readLentAccount(v);
  return a && { userId: a.userId, username: a.username, token: a.token };
}

function readLentAccount(v: unknown): NonNullable<SiteSignIn["lend"]>["accounts"][number] | null {
  const o = obj(v);
  if (!o || typeof o.token !== "string" || !TOKEN_RE.test(o.token)) return null;
  if (typeof o.username !== "string" || !USERNAME_RE.test(o.username) || typeof o.userId !== "string" || !o.userId || o.userId.length > 64) return null;
  const a: NonNullable<SiteSignIn["lend"]>["accounts"][number] = { token: o.token, username: o.username, userId: o.userId };
  if (typeof o.display_name === "string") a.display_name = clip(o.display_name, 128);
  if (o.kind === "human" || o.kind === "bot") a.kind = o.kind;
  // The row's face: a file reference, kept only while it is small.
  const av = obj(o.avatar);
  if (av && typeof av.id === "string") {
    const raw = JSON.stringify(av);
    if (raw.length <= 2048) a.avatar = JSON.parse(raw) as unknown;
  }
  return a;
}

/** `setSiteSignIn`'s word: every account whole or the lend refused; the
 *  session one of them; profiles by the ids `browsers.list` makes. */
export function readSiteSignIn(v: unknown): SiteSignIn | null {
  const o = obj(v);
  if (!o || !Array.isArray(o.skipProfiles) || o.skipProfiles.length > 64) return null;
  const skipProfiles: string[] = [];
  for (const p of o.skipProfiles) {
    const id = readProfileId(p) ?? readSiteProfileId(p);
    if (!id) return null;
    skipProfiles.push(id);
  }
  if (o.lend === null) return { lend: null, skipProfiles };
  const l = obj(o.lend);
  if (!l || !Array.isArray(l.accounts) || l.accounts.length === 0 || l.accounts.length > MAX_LENT_ACCOUNTS) return null;
  const accounts: NonNullable<SiteSignIn["lend"]>["accounts"] = [];
  for (const x of l.accounts) {
    const a = readLentAccount(x);
    if (!a || accounts.some((b) => b.username.toLowerCase() === a.username.toLowerCase())) return null;
    accounts.push(a);
  }
  let session: NonNullable<SiteSignIn["lend"]>["session"] = null;
  if (l.session !== null && l.session !== undefined) {
    const s = obj(l.session);
    const own = s && typeof s.username === "string" ? accounts.find((a) => a.username.toLowerCase() === String(s.username).toLowerCase()) : undefined;
    if (!own || s?.token !== own.token) return null;
    session = { userId: own.userId, username: own.username, token: own.token };
  }
  return { lend: { session, accounts }, skipProfiles };
}
