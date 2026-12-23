// Where the sites' tabs have been (cap `site-history`, ops 12-22 «地址栏和搜索框
// 的联想»): what the address box, the New Tab page and tab mode's 🔍 complete
// from. One history a browser profile, in a database of this computer's
// (`site-history.db`), with what Chrome remembers of the browser profiles
// brought into it (chromeHistory.ts) beside it. Nothing in it leaves the
// computer. Incognito tabs aren't in it, nor what an agent's run opens.
//
// Off until the page says otherwise (`history.keep`): nobody's visits are
// written down before there is something on screen that uses them.

import { chmodSync } from "node:fs";
import type { Session, WebContents } from "electron";

import { log } from "./log";
import { complete, find, urlKey, urlHost, type Entry } from "./siteHistoryFind";
import type { SiteFound } from "../shared/desktopHost.generated";

type Db = import("node:sqlite").DatabaseSync;

/** Chrome's own: past this a page not seen again is forgotten. */
export const KEEP_MS = 90 * 24 * 60 * 60_000;
/** The same page again within this is one visit: a reload, a tab that rested. */
export const SAME_VISIT_MS = 30 * 60_000;
/** An address typed counts as typed if its site comes within this. */
const TYPED_MS = 20_000;
const MAX_URL = 2048;
const MAX_TITLE = 300;
/** The biggest icon kept. */
export const MAX_ICON = 64 * 1024;

export interface BroughtVisit {
  url: string;
  title: string;
  visits: number;
  typed: number;
  /** ms */
  last: number;
}

interface Row extends BroughtVisit {
  brought: BroughtVisit | null;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS visits (profile TEXT, key TEXT, url TEXT, title TEXT, visits INTEGER, typed INTEGER, last INTEGER, PRIMARY KEY (profile, key));
  CREATE TABLE IF NOT EXISTS brought (profile TEXT, source TEXT, key TEXT, url TEXT, title TEXT, visits INTEGER, typed INTEGER, last INTEGER, PRIMARY KEY (profile, source, key));
  CREATE TABLE IF NOT EXISTS gone (profile TEXT, key TEXT, at INTEGER, PRIMARY KEY (profile, key));
  CREATE TABLE IF NOT EXISTS icons (profile TEXT, host TEXT, icon TEXT, own INTEGER, PRIMARY KEY (profile, host));
`;

const isWeb = (url: string): boolean => /^https?:\/\//i.test(url) && url.length <= MAX_URL;
const cut = (title: string): string => title.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
/** The person let a whole site's completion go, not one page. */
const hostMark = (host: string): string => `host ${host}`;

export class SiteHistory {
  private on = false;
  private db: Promise<Db | null> | null = null;
  /** A profile's pages, by key: read once, then kept in step. */
  private readonly rows = new Map<string, Map<string, Row>>();
  private readonly gone = new Map<string, Map<string, number>>();
  private readonly typed = new Map<string, number>();
  /** One thing at a time: an ask never sees half of a write. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {}

  get keeping(): boolean {
    return this.on;
  }

  /** The page's word: write visits down, and answer. What was written stays. */
  keep(on: boolean): void {
    this.on = on;
  }

  private open(): Promise<Db | null> {
    return (this.db ??= (async () => {
      try {
        const { DatabaseSync } = await import("node:sqlite");
        const db = new DatabaseSync(this.file);
        db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
        db.exec(SCHEMA);
        if (process.platform !== "win32") chmodSync(this.file, 0o600);
        const old = this.now() - KEEP_MS;
        db.prepare("DELETE FROM visits WHERE last < ?").run(old);
        db.prepare("DELETE FROM gone WHERE at < ?").run(old);
        return db;
      } catch (err) {
        log("site history not opened:", String(err));
        return null;
      }
    })());
  }

  private run<T>(work: (db: Db) => T, none: T): Promise<T> {
    const done = this.last.then(async () => {
      const db = await this.open();
      return db ? work(db) : none;
    });
    const safe = done.catch((err: unknown) => {
      log("site history failed:", String(err));
      return none;
    });
    this.last = safe;
    return safe;
  }

  private load(db: Db, profile: string): Map<string, Row> {
    const had = this.rows.get(profile);
    if (had) return had;
    const gone = new Map((db.prepare("SELECT key, at FROM gone WHERE profile = ?").all(profile) as { key: string; at: number }[]).map((g) => [g.key, g.at]));
    this.gone.set(profile, gone);
    const rows = new Map<string, Row>();
    for (const v of db.prepare("SELECT key, url, title, visits, typed, last FROM visits WHERE profile = ?").all(profile) as unknown as (BroughtVisit & { key: string })[]) {
      rows.set(v.key, { url: v.url, title: v.title, visits: v.visits, typed: v.typed, last: v.last, brought: null });
    }
    for (const b of db.prepare("SELECT key, url, title, visits, typed, last FROM brought WHERE profile = ?").all(profile) as unknown as (BroughtVisit & { key: string })[]) {
      // Let go here since Chrome last saw it: it stays gone.
      if ((gone.get(b.key) ?? 0) >= b.last) continue;
      const row = rows.get(b.key) ?? { url: b.url, title: b.title, visits: 0, typed: 0, last: 0, brought: null };
      const other = row.brought;
      row.brought = { url: b.url, title: b.title, visits: b.visits + (other?.visits ?? 0), typed: b.typed + (other?.typed ?? 0), last: Math.max(b.last, other?.last ?? 0) };
      rows.set(b.key, row);
    }
    this.rows.set(profile, rows);
    return rows;
  }

  private entries(db: Db, profile: string): Entry[] {
    const out: Entry[] = [];
    for (const [key, r] of this.load(db, profile)) {
      const b = r.brought;
      out.push({ key, url: r.url, title: r.title || b?.title || "", visits: r.visits + (b?.visits ?? 0), typed: r.typed + (b?.typed ?? 0), last: Math.max(r.last, b?.last ?? 0) });
    }
    return out;
  }

  private write(db: Db, profile: string, key: string, r: Row): void {
    db.prepare("INSERT OR REPLACE INTO visits (profile, key, url, title, visits, typed, last) VALUES (?, ?, ?, ?, ?, ?, ?)").run(profile, key, r.url, r.title, r.visits, r.typed, r.last);
  }

  /** A tab of `profile` stands on `url`. */
  visited(profile: string, url: string, title: string): Promise<void> {
    if (!this.on || !isWeb(url)) return Promise.resolve();
    return this.run((db) => {
      const rows = this.load(db, profile);
      const key = urlKey(url);
      const now = this.now();
      const r = rows.get(key) ?? { url, title: "", visits: 0, typed: 0, last: 0, brought: null };
      if (!r.visits || now - r.last > SAME_VISIT_MS) r.visits += 1;
      const mark = `${profile} ${urlHost(url)}`;
      const typed = this.typed.get(mark);
      if (typed !== undefined && now - typed <= TYPED_MS) r.typed += 1;
      this.typed.delete(mark);
      r.url = url;
      r.title = cut(title) || r.title;
      r.last = now;
      rows.set(key, r);
      this.write(db, profile, key, r);
    }, undefined);
  }

  /** The page it stands on said its name since. */
  titled(profile: string, url: string, title: string): Promise<void> {
    const said = cut(title);
    if (!this.on || !said) return Promise.resolve();
    return this.run((db) => {
      const key = urlKey(url);
      const r = this.load(db, profile).get(key);
      if (!r?.visits || r.title === said) return;
      r.title = said;
      this.write(db, profile, key, r);
    }, undefined);
  }

  /** The person went to `url` from an address box: they mean that site. */
  went(profile: string, url: string): void {
    if (this.on && isWeb(url)) this.typed.set(`${profile} ${urlHost(url)}`, this.now());
  }

  /** What `typed` could be: the site it completes to, and the pages it finds. */
  find(profile: string, typed: string): Promise<SiteFound> {
    const none: SiteFound = { pages: [] };
    if (!this.on) return Promise.resolve(none);
    return this.run((db) => {
      const all = this.entries(db, profile);
      const now = this.now();
      const gone = this.gone.get(profile);
      const icon = db.prepare("SELECT icon FROM icons WHERE profile = ? AND host = ?");
      const iconOf = (url: string): { icon?: string } => {
        const i = (icon.get(profile, urlHost(url)) as { icon?: string } | undefined)?.icon;
        return i ? { icon: i } : {};
      };
      const c = complete(all, typed, now, (host, last) => (gone?.get(hostMark(host)) ?? 0) >= last);
      const pages = find(all, typed, now)
        .filter((e) => !c || e.key !== urlKey(c.url))
        .slice(0, 8);
      return { ...(c ? { complete: { ...c, ...iconOf(c.url) } } : null), pages: pages.map((e) => ({ url: e.url, title: e.title, ...iconOf(e.url) })) };
    }, none);
  }

  /** Out of the history: one page, or (`site`) the completion of its site too. */
  forget(profile: string, url: string, site: boolean): Promise<void> {
    return this.run((db) => {
      const rows = this.load(db, profile);
      const now = this.now();
      const key = urlKey(url);
      for (const k of site ? [key, hostMark(urlHost(url))] : [key]) {
        db.prepare("INSERT OR REPLACE INTO gone (profile, key, at) VALUES (?, ?, ?)").run(profile, k, now);
        this.gone.get(profile)?.set(k, now);
      }
      db.prepare("DELETE FROM visits WHERE profile = ? AND key = ?").run(profile, key);
      rows.delete(key);
    }, undefined);
  }

  /** What a browser remembers, in place of what it had said before. */
  bring(profile: string, source: string, pages: readonly BroughtVisit[], icons: ReadonlyMap<string, string>): Promise<void> {
    return this.run((db) => {
      db.exec("BEGIN");
      try {
        db.prepare("DELETE FROM brought WHERE profile = ? AND source = ?").run(profile, source);
        const put = db.prepare("INSERT OR IGNORE INTO brought (profile, source, key, url, title, visits, typed, last) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
        for (const p of pages) if (isWeb(p.url)) put.run(profile, source, urlKey(p.url), p.url, cut(p.title), p.visits, p.typed, p.last);
        // An icon a tab here showed is newer than Chrome's.
        const icon = db.prepare("INSERT INTO icons (profile, host, icon, own) VALUES (?, ?, ?, 0) ON CONFLICT (profile, host) DO UPDATE SET icon = excluded.icon WHERE own = 0");
        for (const [host, i] of icons) if (i.length <= MAX_ICON * 2) icon.run(profile, host, i);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      this.rows.delete(profile);
    }, undefined);
  }

  /** Stop having what `source` said. */
  unbring(profile: string, source: string): Promise<void> {
    return this.run((db) => {
      db.prepare("DELETE FROM brought WHERE profile = ? AND source = ?").run(profile, source);
      this.rows.delete(profile);
    }, undefined);
  }

  /** A profile's whole history (deleted, or what its sites stored forgotten). */
  clear(profile: string): Promise<void> {
    return this.run((db) => {
      for (const table of ["visits", "brought", "gone", "icons"]) db.prepare(`DELETE FROM ${table} WHERE profile = ?`).run(profile);
      this.rows.delete(profile);
      this.gone.delete(profile);
    }, undefined);
  }

  needsIcon(profile: string, host: string): Promise<boolean> {
    return this.run((db) => !db.prepare("SELECT 1 FROM icons WHERE profile = ? AND host = ? AND own = 1").get(profile, host), false);
  }

  setIcon(profile: string, host: string, icon: string): Promise<void> {
    return this.run((db) => void db.prepare("INSERT OR REPLACE INTO icons (profile, host, icon, own) VALUES (?, ?, ?, 1)").run(profile, host, icon), undefined);
  }

  /** Tests: everything asked for so far is written. */
  async close(): Promise<void> {
    await this.last;
    (await this.db)?.close();
    this.db = null;
  }
}

/** How long a tab stands on a page before it was there: a redirect the page
 *  makes itself goes through quicker. */
export const SETTLE_MS = 800;

/** Write down where the site in `contents` goes. `held`: an agent's run has
 *  the tab, and what it opens isn't the person's. */
export function recordVisits(contents: WebContents, history: SiteHistory, profile: string, held: () => boolean): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let here: string | null = null;
  const stood = (url: string) => {
    if (timer) clearTimeout(timer);
    if (here !== null && urlKey(url) !== urlKey(here)) here = null;
    timer = setTimeout(() => {
      timer = null;
      if (contents.isDestroyed() || held()) return;
      here = url;
      void history.visited(profile, url, contents.getTitle());
    }, SETTLE_MS);
  };
  contents.on("did-navigate", (_e, url, code) => {
    if (code >= 400) {
      if (timer) clearTimeout(timer);
      timer = null;
      here = null;
      return;
    }
    stood(url);
  });
  contents.on("did-navigate-in-page", (_e, url, main) => {
    if (main && (here === null || urlKey(url) !== urlKey(here))) stood(url);
  });
  contents.on("page-title-updated", (_e, title) => {
    if (here && !held()) void history.titled(profile, here, title);
  });
  contents.on("page-favicon-updated", (_e, icons) => {
    const url = contents.getURL();
    if (history.keeping && !held() && icons[0] && isWeb(url)) void keepIcon(contents.session, history, profile, urlHost(url), icons[0]);
  });
  contents.once("destroyed", () => {
    if (timer) clearTimeout(timer);
  });
}

async function keepIcon(ses: Session, history: SiteHistory, profile: string, host: string, link: string): Promise<void> {
  try {
    if (!(await history.needsIcon(profile, host))) return;
    if (/^data:image\//i.test(link)) {
      if (link.length <= MAX_ICON) await history.setIcon(profile, host, link);
      return;
    }
    if (!isWeb(link)) return;
    const r = await ses.fetch(link, { signal: AbortSignal.timeout(10_000) });
    const type = (r.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!r.ok || !/^image\/[\w.+-]+$/.test(type)) return;
    const bytes = Buffer.from(await r.arrayBuffer());
    if (bytes.length && bytes.length <= MAX_ICON) await history.setIcon(profile, host, `data:${type};base64,${bytes.toString("base64")}`);
  } catch {
    // No icon: the row has the globe.
  }
}
