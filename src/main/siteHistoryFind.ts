// What was typed in an address box, looked for in a profile's history
// (siteHistory.ts): which pages it finds, best first, and the site it
// completes to. Pure, so it can be tested without a database or Electron.

export interface Entry {
  key: string;
  url: string;
  title: string;
  visits: number;
  typed: number;
  /** ms */
  last: number;
}

const bare = (host: string): string => host.toLowerCase().replace(/^www\./, "");

/** A page's host, `www.` left out. */
export function urlHost(url: string): string {
  try {
    return bare(new URL(url).host);
  } catch {
    return "";
  }
}

/** Two addresses of one page: http or https, `www.` or not, a last slash, a
 *  place in it (`#part`; an app's `#/route` is a page of its own). */
export function urlKey(url: string): string {
  try {
    const u = new URL(url);
    const hash = /^#[/!]/.test(u.hash) ? u.hash : "";
    return `${bare(u.host)}${u.pathname.replace(/\/+$/, "")}${u.search}${hash}`;
  } catch {
    return url;
  }
}

const DAY = 24 * 60 * 60_000;

/** How much a page is gone to: often, lately, and above all by its address. */
export function weight(e: Pick<Entry, "visits" | "typed" | "last">, now: number): number {
  const days = (now - e.last) / DAY;
  const fresh = days <= 4 ? 100 : days <= 14 ? 70 : days <= 31 ? 50 : days <= 90 ? 30 : 10;
  return fresh * (1 + Math.log1p(e.visits) + 2 * Math.log1p(e.typed));
}

/** Chinese, Japanese, Korean: a title has no spaces to start a word at. */
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const edge = (c: string | undefined): boolean => c === undefined || !/[\p{L}\p{N}]/u.test(c);

/** Where `term` starts a word of `text`, or -1. */
function wordAt(text: string, term: string): number {
  for (let i = text.indexOf(term); i >= 0; i = text.indexOf(term, i + 1)) if (edge(text[i - 1])) return i;
  return -1;
}

/** How well one term fits: the site's own name best, then a word of the title,
 *  then anywhere in the address. 0: not at all. */
function fit(term: string, host: string, rest: string, title: string): number {
  if (host.startsWith(term)) return 4;
  if (wordAt(host, term) >= 0) return 3;
  if (CJK.test(term) ? title.includes(term) : wordAt(title, term) >= 0) return 3;
  if (`${host}${rest}`.startsWith(term)) return 4;
  if (wordAt(rest, term) >= 0) return 1.5;
  return term.length >= 3 && (title.includes(term) || host.includes(term) || rest.includes(term)) ? 1 : 0;
}

/** What was typed, as it is looked for: no scheme, any case. */
export const plain = (typed: string): string => typed.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "");

function readable(rest: string): string {
  try {
    return decodeURIComponent(rest).toLowerCase();
  } catch {
    return rest.toLowerCase();
  }
}

/** The pages `typed` finds, best first: every word of it is in each. */
export function find(entries: readonly Entry[], typed: string, now: number): Entry[] {
  const terms = plain(typed).split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const out: { e: Entry; score: number }[] = [];
  for (const e of entries) {
    const at = e.key.search(/[/?#]/);
    const host = at < 0 ? e.key : e.key.slice(0, at);
    const rest = at < 0 ? "" : readable(e.key.slice(at));
    const title = e.title.toLowerCase();
    let sum = 0;
    for (const term of terms) {
      const f = fit(term, host, rest, title);
      if (!f) {
        sum = 0;
        break;
      }
      sum += f;
    }
    if (sum) out.push({ e, score: (sum / terms.length) * weight(e, now) });
  }
  return out.sort((a, b) => b.score - a.score || b.e.last - a.e.last).map((x) => x.e);
}

export interface Completed {
  /** The whole of it, starting with what was typed. */
  text: string;
  url: string;
  title: string;
}

/** Once is a link followed; twice, or typed, is somewhere one goes. */
const goesThere = (visits: number, typed: number): boolean => typed > 0 || visits >= 2;

/** What `typed` is the beginning of: a site gone to before (`git` ⇒
 *  `github.com`), or past a `/`, a page of it. Null: nothing one goes to.
 *  `let` says the person let a site's completion go since it was last seen. */
export function complete(entries: readonly Entry[], typed: string, now: number, letGo: (host: string, last: number) => boolean = () => false): Completed | null {
  const text = typed.toLowerCase();
  if (!text || /\s/.test(typed) || text.includes("://")) return null;
  const www = text.startsWith("www.") ? "www." : "";
  const from = text.slice(www.length);
  if (!from) return null;

  if (from.includes("/")) {
    let best: { e: Entry; score: number } | null = null;
    for (const e of entries) {
      if (!e.key.toLowerCase().startsWith(from) || !goesThere(e.visits, e.typed)) continue;
      const score = weight(e, now);
      if (!best || score > best.score) best = { e, score };
    }
    return best && { text: www + best.e.key, url: best.e.url, title: best.e.title };
  }

  const hosts = new Map<string, { score: number; visits: number; typed: number; last: number; top: Entry; root?: Entry }>();
  for (const e of entries) {
    if (!e.key.startsWith(from)) continue;
    const at = e.key.search(/[/?#]/);
    const host = at < 0 ? e.key : e.key.slice(0, at);
    if (!host.startsWith(from)) continue;
    const h = hosts.get(host);
    const score = weight(e, now);
    if (!h) hosts.set(host, { score, visits: e.visits, typed: e.typed, last: e.last, top: e, ...(at < 0 ? { root: e } : null) });
    else {
      h.score += score;
      h.visits += e.visits;
      h.typed += e.typed;
      if (e.last > h.last) [h.last, h.top] = [e.last, e];
      if (at < 0) h.root = e;
    }
  }
  let won: { host: string; score: number; top: Entry; root?: Entry } | null = null;
  for (const [host, h] of hosts) {
    if (!goesThere(h.visits, h.typed) || letGo(host, h.last)) continue;
    if (!won || h.score > won.score) won = { host, score: h.score, top: h.top, root: h.root };
  }
  if (!won) return null;
  // The site's own front page, as it is reached: its scheme and its `www.`.
  return { text: www + won.host, url: won.root?.url ?? `${new URL(won.top.url).origin}/`, title: won.root?.title ?? "" };
}
