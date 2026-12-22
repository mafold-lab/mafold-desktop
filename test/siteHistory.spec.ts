// What an address box completes from (cap `site-history`, ops 12-22): the
// history a profile keeps, what is found in it, what Chrome's brings, and
// what may be asked of Google.

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/main/log", () => ({ log: () => {}, redact: (s: string) => s }));
vi.mock("electron", () => ({ session: {}, app: {} }));

import { readChromeHistory, readChromeIcons } from "../src/main/browserProfiles/chromeHistory";
import { isSearch, readSuggestions } from "../src/main/searchSuggest";
import { KEEP_MS, recordVisits, SAME_VISIT_MS, SETTLE_MS, SiteHistory } from "../src/main/siteHistory";
import { complete, find, urlKey, type Entry } from "../src/main/siteHistoryFind";

const DAY = 24 * 60 * 60_000;
const T0 = Date.UTC(2026, 11, 22);
let dir = "";
let now = T0;
let h: SiteHistory;
const open = () => {
  h = new SiteHistory(join(dir, "site-history.db"), () => now);
  h.keep(true);
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "site-history-"));
  now = T0;
  open();
});
afterEach(async () => {
  vi.useRealTimers();
  await h.close();
  rmSync(dir, { recursive: true, force: true });
});
const urls = async (typed: string, profile = "default") => (await h.find(profile, typed)).pages.map((p) => p.url);
/** Gone to `n` times, on days of their own. */
const go = async (url: string, title: string, n = 2, profile = "default") => {
  for (let i = 0; i < n; i++) {
    now += SAME_VISIT_MS + 1;
    await h.visited(profile, url, title);
  }
};

describe("one page, whichever way it is written", () => {
  it("is the same page", () => {
    for (const u of ["http://github.com", "https://www.github.com/", "https://github.com/#top"]) expect(urlKey(u), u).toBe("github.com");
    expect(urlKey("https://app.example.com/#/inbox")).toBe("app.example.com#/inbox");
    expect(urlKey("https://github.com/a/?q=1")).toBe("github.com/a?q=1");
  });
});

describe("what was typed", () => {
  it("completes to a site gone to before, however deep in it", async () => {
    await go("https://github.com/mafold-lab/mafold/pulls", "Pull requests");
    expect((await h.find("default", "g")).complete).toMatchObject({ text: "github.com", url: "https://github.com/" });
    expect((await h.find("default", "GitH")).complete?.text).toBe("github.com");
    expect((await h.find("default", "www.g")).complete?.text).toBe("www.github.com");
    expect((await h.find("default", "hub")).complete).toBeUndefined();
  });

  it("doesn't complete to somewhere passed through once, but finds it", async () => {
    await go("https://gone-once.example/a", "Once", 1);
    const f = await h.find("default", "gone");
    expect(f.complete).toBeUndefined();
    expect(f.pages.map((p) => p.url)).toEqual(["https://gone-once.example/a"]);
  });

  it("completes a path past a slash", async () => {
    await go("https://github.com/mafold-lab/mafold", "mafold");
    expect((await h.find("default", "github.com/maf")).complete).toMatchObject({ text: "github.com/mafold-lab/mafold", url: "https://github.com/mafold-lab/mafold" });
  });

  it("completes to the one typed, over one opened more", async () => {
    await go("https://gist.github.com/", "Gists", 6);
    await go("https://gitlab.com/", "GitLab", 2);
    expect((await h.find("default", "gi")).complete?.text).toBe("gist.github.com");
    now += DAY;
    h.went("default", "https://gitlab.com/");
    await h.visited("default", "https://gitlab.com/users", "GitLab");
    expect((await h.find("default", "gi")).complete?.text).toBe("gitlab.com");
  });

  it("finds by every word, in the title or the address, Chinese too", async () => {
    await go("https://docs.google.com/document/d/1", "发布计划 - Google Docs", 1);
    await go("https://docs.google.com/document/d/2", "Release plan - Google Docs", 1);
    expect(await urls("计划")).toEqual(["https://docs.google.com/document/d/1"]);
    expect(await urls("docs release")).toEqual(["https://docs.google.com/document/d/2"]);
    expect(await urls("docs nothing")).toEqual([]);
    expect(await urls("   ")).toEqual([]);
  });

  it("puts what is gone to lately over what was once", () => {
    const e = (key: string, days: number, visits = 3): Entry => ({ key, url: `https://${key}`, title: "News", visits, typed: 0, last: T0 - days * DAY });
    expect(find([e("a.com", 80), e("b.com", 1)], "news", T0).map((x) => x.key)).toEqual(["b.com", "a.com"]);
    expect(complete([], "a", T0)).toBeNull();
  });

  it("answers quickly with ten thousand pages", () => {
    const many = Array.from({ length: 10_000 }, (_, i): Entry => ({ key: `site${i % 900}.com/p/${i}`, url: `https://site${i % 900}.com/p/${i}`, title: `Page ${i} of things`, visits: i % 7, typed: 0, last: T0 - i * 60_000 }));
    const t = performance.now();
    for (const q of ["s", "si", "site1", "page things"]) {
      find(many, q, T0);
      complete(many, q, T0);
    }
    expect((performance.now() - t) / 4).toBeLessThan(150);
  });
});

describe("the history", () => {
  it("writes nothing down, and finds nothing, until the page turns it on", async () => {
    h.keep(false);
    await go("https://github.com/", "GitHub");
    expect(existsSync(join(dir, "site-history.db"))).toBe(false);
    h.keep(true);
    expect(await urls("git")).toEqual([]);
  });

  it("is each profile's own", async () => {
    await go("https://github.com/", "GitHub", 1, "p-00000001");
    expect(await urls("git")).toEqual([]);
    expect(await urls("git", "p-00000001")).toHaveLength(1);
    await h.clear("p-00000001");
    expect(await urls("git", "p-00000001")).toEqual([]);
  });

  it("comes back after a restart, and lets go of what is ninety days old", async () => {
    await go("https://github.com/", "GitHub", 1);
    await h.close();
    open();
    expect(await urls("git")).toHaveLength(1);
    await h.close();
    now += KEEP_MS + 1;
    open();
    expect(await urls("git")).toEqual([]);
  });

  it("counts a reload once", async () => {
    await h.visited("default", "https://github.com/", "GitHub");
    await h.visited("default", "https://github.com/", "GitHub");
    expect((await h.find("default", "git")).complete).toBeUndefined();
  });

  it("keeps the web only", async () => {
    await h.visited("default", "file:///etc/hosts", "hosts");
    await h.visited("default", `https://long.example/${"a".repeat(3000)}`, "long");
    expect(await urls("hosts")).toEqual([]);
    expect(await urls("long")).toEqual([]);
  });

  it("forgets a page, and a site's completion until it is gone to again", async () => {
    await go("https://github.com/", "GitHub");
    await go("https://github.com/a", "A page");
    await h.forget("default", "https://github.com/", true);
    const f = await h.find("default", "git");
    expect(f.complete).toBeUndefined();
    expect(f.pages.map((p) => p.url)).toEqual(["https://github.com/a"]);
    await go("https://github.com/a", "A page", 1);
    expect((await h.find("default", "git")).complete?.text).toBe("github.com");
  });
});

describe("what Chrome remembers", () => {
  const page = (url: string, title: string, last = T0, visits = 3) => ({ url, title, visits, typed: 0, last });

  it("is found beside what was seen here, and a page let go stays gone when it is read again", async () => {
    await go("https://github.com/", "GitHub", 1);
    const chrome = [page("https://www.github.com", "GitHub in Chrome"), page("https://openrouter.ai/", "OpenRouter")];
    await h.bring("default", "chrome:Default", chrome, new Map([["openrouter.ai", "data:image/png;base64,AA=="]]));
    expect((await h.find("default", "g")).complete).toMatchObject({ url: "https://github.com/", title: "GitHub" });
    expect((await h.find("default", "open")).complete).toMatchObject({ text: "openrouter.ai", icon: "data:image/png;base64,AA==" });
    now += 1000;
    await h.forget("default", "https://openrouter.ai/", true);
    await h.bring("default", "chrome:Default", chrome, new Map());
    expect(await h.find("default", "open")).toEqual({ pages: [] });
    // Gone to in Chrome since: it is back.
    await h.bring("default", "chrome:Default", [page("https://openrouter.ai/", "OpenRouter", now + 1)], new Map());
    expect((await h.find("default", "open")).complete?.text).toBe("openrouter.ai");
  });

  it("goes when that browser profile is taken out, and what was seen here stays", async () => {
    await go("https://github.com/", "GitHub");
    await h.bring("default", "chrome:Default", [page("https://openrouter.ai/", "OpenRouter")], new Map());
    await h.unbring("default", "chrome:Default");
    expect(await h.find("default", "open")).toEqual({ pages: [] });
    expect((await h.find("default", "git")).complete).toBeTruthy();
  });

  it("is read from its own databases, hidden pages left out", async () => {
    const at = (ms: number) => BigInt(ms + 11_644_473_600_000) * 1000n;
    const file = join(dir, "History");
    const d = new DatabaseSync(file);
    d.exec("CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, typed_count INTEGER, last_visit_time INTEGER, hidden INTEGER)");
    const put = d.prepare("INSERT INTO urls (url, title, visit_count, typed_count, last_visit_time, hidden) VALUES (?, ?, ?, ?, ?, ?)");
    put.run("https://github.com/", "GitHub", 9, 2, at(T0), 0);
    put.run("https://mail.google.com/mail/u/0/", "Inbox", 4, 0, at(T0 - DAY), 0);
    put.run("https://ads.example/frame", "", 1, 0, at(T0), 1);
    put.run("chrome://settings/", "Settings", 1, 0, at(T0), 0);
    d.close();
    expect(await readChromeHistory(file)).toEqual([
      { url: "https://github.com/", title: "GitHub", visits: 9, typed: 2, last: T0 },
      { url: "https://mail.google.com/mail/u/0/", title: "Inbox", visits: 4, typed: 0, last: T0 - DAY },
    ]);
    expect((await readChromeHistory(file, (host) => host === "mail.google.com")).map((p) => p.title)).toEqual(["Inbox"]);
  });

  it("brings each site's icon, the one nearest 32 px", async () => {
    const file = join(dir, "Favicons");
    const d = new DatabaseSync(file);
    d.exec("CREATE TABLE icon_mapping (page_url TEXT, icon_id INTEGER); CREATE TABLE favicon_bitmaps (id INTEGER PRIMARY KEY, icon_id INTEGER, image_data BLOB, width INTEGER)");
    d.exec("INSERT INTO icon_mapping VALUES ('https://github.com/a', 1), ('https://other.example/', 2)");
    const put = d.prepare("INSERT INTO favicon_bitmaps (icon_id, image_data, width) VALUES (?, ?, ?)");
    const png = (n: number) => new Uint8Array([0x89, 0x50, n]);
    put.run(1, png(16), 16);
    put.run(1, png(32), 32);
    put.run(2, png(1), 32);
    d.close();
    expect([...(await readChromeIcons(file, new Set(["github.com"])))]).toEqual([["github.com", `data:image/png;base64,${Buffer.from(png(32)).toString("base64")}`]]);
  });
});

describe("a tab", () => {
  const tab = (held = () => false) => {
    vi.useFakeTimers();
    const c = Object.assign(new EventEmitter(), { url: "", title: "", isDestroyed: () => false, getTitle: () => c.title, getURL: () => c.url, session: {} });
    const seen: string[] = [];
    const history = { keeping: true, visited: (p: string, u: string, t: string) => void seen.push(`${p} ${u} ${t}`), titled: (_p: string, u: string, t: string) => void seen.push(`title ${u} ${t}`) };
    recordVisits(c as never, history as never, "default", held);
    return { c, seen };
  };

  it("is written down once it stands on a page, not for a redirect on the way", () => {
    const { c, seen } = tab();
    c.emit("did-navigate", {}, "https://t.co/x", 200);
    vi.advanceTimersByTime(SETTLE_MS / 2);
    c.title = "GitHub";
    c.emit("did-navigate", {}, "https://github.com/", 200);
    vi.advanceTimersByTime(SETTLE_MS);
    c.emit("page-title-updated", {}, "GitHub · Home");
    c.emit("did-navigate-in-page", {}, "https://github.com/#top", true);
    c.emit("did-navigate-in-page", {}, "https://ads.example/", false);
    vi.advanceTimersByTime(SETTLE_MS);
    c.emit("did-navigate-in-page", {}, "https://github.com/pulls", true);
    vi.advanceTimersByTime(SETTLE_MS);
    expect(seen).toEqual(["default https://github.com/ GitHub", "title https://github.com/ GitHub · Home", "default https://github.com/pulls GitHub"]);
  });

  it("isn't while an agent's run has it, nor for a page that isn't there", () => {
    let held = true;
    const { c, seen } = tab(() => held);
    c.emit("did-navigate", {}, "https://github.com/", 200);
    vi.advanceTimersByTime(SETTLE_MS);
    c.emit("page-title-updated", {}, "GitHub");
    held = false;
    c.emit("did-navigate", {}, "https://github.com/nope", 404);
    vi.advanceTimersByTime(SETTLE_MS);
    expect(seen).toEqual([]);
  });
});

describe("what Google is asked", () => {
  it("is a search, never an address or the beginning of one", () => {
    for (const s of ["weather", "天气", "how tall is it", "node.js tutorial"]) expect(isSearch(s), s).toBe(true);
    for (const s of ["", "  ", "github.", "github.com", "localhost:3000", "a/b", "me@example.com", "https://x y", "x".repeat(121)]) expect(isSearch(s), s).toBe(false);
  });

  it("answers searches, its own links left out", () => {
    const body = `)]}'\n${JSON.stringify(["old n", ["old navy", "https://oldnavy.ca/", "old navy hours"], ["", "", ""], [], { "google:suggesttype": ["QUERY", "NAVIGATION", "QUERY"] }])}`;
    expect(readSuggestions(body)).toEqual(["old navy", "old navy hours"]);
    expect(readSuggestions("{}")).toEqual([]);
  });
});
