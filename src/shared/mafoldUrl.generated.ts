// GENERATED from client-shared/mafoldUrl.ts — DO NOT EDIT.
// `mafold://` — one address for every place in Mafold (ops 12-27 「我需要设计一套
// mafold:// 的协议 主要是为了desk里面打开文件 / 打开miniapp 更加舒服」, picked
// "Match them"): a mafold.com link with `mafold://` where `https://mafold.com/`
// was. What has no page on the web gets one under `mafold.com/open/`.
//
//   mafold://app#<chat>[/<message>]     a place in the app, as `/app#…`
//   mafold://share/<id>  p/<id>  join/<code>
//   mafold://profile/@ada               mafold.com/@ada
//   mafold://post/@ada/<slug>           mafold.com/@ada/<slug>
//   mafold://app/<owner>/<slug>[/<path>][?in=<chat>]      ┐
//   mafold://space/<group id | @name>/<path>              │ mafold.com/open/…
//   mafold://file/<chat>/<message>/<n>   its nth attachment │
//   mafold://channel/<chat>/<channel>                     │
//   mafold://new   mafold://settings[/<page>]             ┘
//
// People are the one exception to the rule: in a URL what stands before `@` is
// a sign-in name, so `mafold://@ada` reads as `mafold://ada`.
//
// An address only OPENS: it never sends, pays, installs or joins, and it adds
// no permission. It is a stranger's text, so the reader is strict: anything
// else is null, and the caller says so rather than guess.

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ID = new RegExp(`^${UUID}$`, "i");
const HANDLE = /^@[a-z0-9_][a-z0-9_.:-]{0,63}$/i;
/** An app's owner may be an agent (`mafold:garden`). */
const APP_OWNER = /^[a-z0-9_][a-z0-9_.-]*(?::[a-z0-9_][a-z0-9_.-]*)?$/i;
const APP_SLUG = /^[a-z0-9_][a-z0-9_.-]*$/i;
const MOST = 2048;

export const MAFOLD_SITE = "https://mafold.com/";
const SCHEME = "mafold://";

export type MafoldPlace =
  /** `#<chat>`, `#<chat>/<message>`, `#garden`, `#@ada` … as the app's own hash. */
  | { kind: "place"; hash: string }
  | { kind: "share"; id: string }
  | { kind: "doc"; id: string; at?: string }
  | { kind: "join"; code: string }
  | { kind: "profile"; who: string }
  | { kind: "post"; by: string; slug: string }
  /** `path`: where in the app; `chat`: the conversation the run is bound to. */
  | { kind: "app"; app: string; path?: string; chat?: string }
  /** `owner`: a group's id, or `@name`. */
  | { kind: "space"; owner: string; path: string; at?: string }
  /** `n`: which attachment, from 1. */
  | { kind: "file"; chat: string; message: string; n: number; at?: string }
  | { kind: "channel"; chat: string; channel: string }
  | { kind: "new" }
  | { kind: "settings"; section?: string };

/** Text that means to be one of these addresses, readable or not. */
export const isMafoldUrl = (raw: string): boolean => /^\s*mafold:\/\//i.test(raw);

/** The place a `mafold://` address names; null for anything that isn't one. */
export function parseMafoldUrl(raw: string): MafoldPlace | null {
  const text = raw.trim();
  if (text.length > MOST) return null;
  const m = /^mafold:\/\/([a-z]+)(?:\/([^?#]*))?(?:\?([^#]*))?(?:#(.*))?$/i.exec(text);
  if (!m) return null;
  const kind = m[1].toLowerCase();
  const query = m[3] ?? "";
  const at = m[4] || undefined;
  const path = (m[2] ?? "").replace(/\/$/, "");
  let p: string[];
  try {
    p = path ? path.split("/").map(decodeURIComponent) : [];
  } catch {
    return null;
  }
  // No empty or dotted step, and none that hides a slash: a path is what it reads.
  // eslint-disable-next-line no-control-regex
  if (p.some((s) => !s || s === "." || s === ".." || /[/\\\u0000-\u001f\u007f]/.test(s))) return null;
  const here = at ? { at } : null;

  switch (kind) {
    case "app": {
      if (!p.length) return at && !query ? { kind: "place", hash: `#${at}` } : null;
      if (p.length < 2 || !APP_OWNER.test(p[0]) || !APP_SLUG.test(p[1])) return null;
      const chat = param(query, "in");
      if (chat !== null && !ID.test(chat)) return null;
      return { kind: "app", app: `${p[0]}/${p[1]}`, ...(p.length > 2 ? { path: p.slice(2).join("/") } : null), ...(chat ? { chat: chat.toLowerCase() } : null) };
    }
    case "share":
      return p.length === 1 && /^[A-Za-z0-9_-]{16,64}$/.test(p[0]) ? { kind, id: p[0] } : null;
    case "p":
      return p.length === 1 && /^[A-Za-z0-9_-]{4,64}$/.test(p[0]) ? { kind: "doc", id: p[0], ...here } : null;
    case "join":
      return p.length === 1 && /^[A-Za-z0-9_-]{8,64}$/.test(p[0]) ? { kind, code: p[0] } : null;
    case "profile":
      return p.length === 1 && HANDLE.test(p[0]) ? { kind, who: p[0] } : null;
    case "post":
      return p.length === 2 && HANDLE.test(p[0]) ? { kind, by: p[0], slug: p[1] } : null;
    case "space":
      return p.length > 1 && (ID.test(p[0]) || HANDLE.test(p[0])) ? { kind, owner: p[0], path: p.slice(1).join("/"), ...here } : null;
    case "file":
      return p.length === 3 && ID.test(p[0]) && ID.test(p[1]) && /^[1-9]\d?$/.test(p[2]) ? { kind, chat: p[0].toLowerCase(), message: p[1].toLowerCase(), n: Number(p[2]), ...here } : null;
    case "channel":
      return p.length === 2 && ID.test(p[0]) && ID.test(p[1]) ? { kind, chat: p[0].toLowerCase(), channel: p[1].toLowerCase() } : null;
    case "new":
      return p.length ? null : { kind };
    case "settings":
      return p.length < 2 && (!p[0] || /^[a-z][a-z0-9_-]{0,63}$/i.test(p[0])) ? { kind, ...(p[0] ? { section: p[0] } : null) } : null;
    default:
      return null;
  }
}

/** One query parameter, without `URLSearchParams` (a phone's may lack it).
 *  Null when absent; "" when it can't be read, which passes no check. */
function param(query: string, name: string): string | null {
  for (const pair of query.split("&")) {
    const eq = pair.indexOf("=");
    if ((eq < 0 ? pair : pair.slice(0, eq)) !== name) continue;
    try {
      return eq < 0 ? "" : decodeURIComponent(pair.slice(eq + 1));
    } catch {
      return "";
    }
  }
  return null;
}

/** One step of a path. `@` and `:` stay as they are: names read as names. */
const step = (s: string) => encodeURIComponent(s).replace(/%40/g, "@").replace(/%3A/gi, ":").replace(/[()']/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const steps = (path: string) => path.split("/").map(step).join("/");
const tail = (at?: string) => (at ? `#${at}` : "");

/** What follows `mafold://`. */
function rest(p: MafoldPlace): string {
  switch (p.kind) {
    case "place": return `app${p.hash}`;
    case "share": return `share/${p.id}`;
    case "doc": return `p/${p.id}${tail(p.at)}`;
    case "join": return `join/${p.code}`;
    case "profile": return `profile/${step(p.who)}`;
    case "post": return `post/${step(p.by)}/${step(p.slug)}`;
    case "app": return `app/${steps(p.app)}${p.path ? `/${steps(p.path)}` : ""}${p.chat ? `?in=${p.chat}` : ""}`;
    case "space": return `space/${step(p.owner)}/${steps(p.path)}${tail(p.at)}`;
    case "file": return `file/${p.chat}/${p.message}/${p.n}${tail(p.at)}`;
    case "channel": return `channel/${p.chat}/${p.channel}`;
    case "new": return "new";
    case "settings": return `settings${p.section ? `/${step(p.section)}` : ""}`;
  }
}

/** The address, as the address box shows it and another program opens it. */
export const mafoldUrl = (p: MafoldPlace): string => SCHEME + rest(p);

/** The same place as a web link — what Copy Link gives: in Mafold it opens
 *  there, for anyone else in the browser. */
export function mafoldWebUrl(p: MafoldPlace): string {
  const r = rest(p);
  switch (p.kind) {
    case "place":
    case "share":
    case "doc":
    case "join":
      return MAFOLD_SITE + r;
    case "profile":
    case "post":
      return MAFOLD_SITE + r.slice(r.indexOf("/") + 1);
    default:
      return `${MAFOLD_SITE}open/${r}`;
  }
}

/** The `mafold://` address of a `/open/…` link on our site (`here`: the page's
 *  own origin, which a branch preview or dev serves the site from) — readable
 *  or not, so an address this build doesn't know still says so. Null for any
 *  other link: those open as they always have. */
export function openLinkOf(raw: string, here?: string): string | null {
  const text = raw.trim();
  for (const site of [MAFOLD_SITE, "https://www.mafold.com/", ...(here ? [`${here}/`] : [])]) {
    const start = `${site}open/`;
    if (text.slice(0, start.length).toLowerCase() === start.toLowerCase() && text.length > start.length) return SCHEME + text.slice(start.length);
  }
  return null;
}

// ── In prose ─────────────────────────────────────────────────────────────────

const LOOSE = /mafold:\/\/[^\s<>"'`|]+/gi;
/** Chinese runs on after an address without a space, as after a link
 *  (autolinkCjk.ts); an address of ours spells such letters `%E8…`. */
const RUNS_ON = /[⺀-⿿　-〿぀-ヿ㄀-ㇿ㈀-鿿가-힯豈-﫿︰-﹏＀-￯\u{20000}-\u{3FFFF}]/u;
const TRAILING = /[?!.,:;*_~]+$/;

/** The addresses standing in a run of prose. Only ones that read: a bare
 *  `mafold://…` in an explanation stays the words it is. */
export function mafoldUrlsIn(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (const m of text.matchAll(LOOSE)) {
    if (m.index > 0 && /[\w/.-]/.test(text[m.index - 1])) continue;
    let url = m[0];
    const cut = RUNS_ON.exec(url);
    if (cut) url = url.slice(0, cut.index);
    url = url.replace(TRAILING, "");
    while (url.endsWith(")") && url.split(")").length > url.split("(").length) url = url.slice(0, -1).replace(TRAILING, "");
    if (parseMafoldUrl(url)) out.push({ start: m.index, end: m.index + url.length });
  }
  return out;
}

type MdNode = { type: string; value?: string; url?: string; children?: MdNode[] };

function linkIn(node: MdNode): void {
  const kids = node.children;
  if (!kids || node.type === "link" || node.type === "linkReference") return;
  node.children = kids.flatMap((kid) => {
    if (kid.type !== "text" || !kid.value) {
      linkIn(kid);
      return [kid];
    }
    const { value } = kid;
    const urls = mafoldUrlsIn(value);
    if (!urls.length) return [kid];
    const out: MdNode[] = [];
    let last = 0;
    for (const { start, end } of urls) {
      if (start > last) out.push({ type: "text", value: value.slice(last, start) });
      const url = value.slice(start, end);
      out.push({ type: "link", url, children: [{ type: "text", value: url }] });
      last = end;
    }
    if (last < value.length) out.push({ type: "text", value: value.slice(last) });
    return out;
  });
}

/** GFM links a bare `https://…`; this does the same for an address. */
export const remarkMafoldUrls = () => (tree: unknown) => linkIn(tree as MdNode);
