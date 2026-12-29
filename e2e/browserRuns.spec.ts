// An agent's browser program (cap `browser-runs`, src/main/browserRuns/), in
// the real shell: the door open only while the page listens, a program handed
// over once through it, working in a tab the page opened in the background —
// real presses and typing, never a password field — in a sandbox with no
// network, stopped at once by the page or by its client going, and waiting
// while the person has its tabs. The fixture page plays the page: it opens
// each tab asked for as a `<webview>`, laid out and out of sight, as
// sites.spec.ts does; the test plays the agent's client.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { launch, startOrigins, type Launched, type Origins } from "./fixtures";

const AGENT = "opsdu:claude-code";

let origins: Origins;
let l: Launched;
const sockets: Socket[] = [];

test.beforeAll(async () => {
  origins = await startOrigins();
});
test.afterAll(async () => {
  await origins.close();
});
test.afterEach(async () => {
  for (const s of sockets.splice(0)) s.destroy();
  await l?.app.close();
});

interface PageRuns {
  /** Every `browser-runs` event, as the page heard it. */
  heard: Array<Record<string, unknown>>;
  /** How a tab of a run is kept out of sight. */
  hide: string;
  /** How it answers an ask: with the tab it made, nothing, or another tab. */
  answer: "made" | "none" | "old";
  old: number;
  off: () => void;
}

/** The page's half: listen, and open each tab asked for. */
async function open(confirm: "yes" | "no" = "yes"): Promise<void> {
  l = await launch(origins.web, origins.api, { MAFOLD_DESKTOP_TEST_CONFIRM: confirm });
  await l.page.waitForSelector("#h");
  await listen();
}

const listen = () =>
  l.page.evaluate(() => {
    const host = (window as unknown as { mafoldHost: { on(n: string, cb: (e: Record<string, unknown>) => void): () => void; browserRuns: { tab(ask: string, tab: number | null): void; place(ask: string, who: unknown): void } } }).mafoldHost;
    const w = window as unknown as { __runs: PageRuns; __tabs: Map<number, HTMLElement> };
    const tabs = (w.__tabs = new Map());
    const runs: PageRuns = (w.__runs = { heard: [], hide: "opacity:0;pointer-events:none", answer: "made", old: 0, off: () => {} });
    runs.off = host.on("browser-runs", (e) => {
      runs.heard.push(e);
      if (e.kind === "close") tabs.get(e.tab as number)?.remove();
      if (e.kind === "place" && runs.answer !== "none") host.browserRuns.place(e.ask as string, { userId: "u1", username: "ops", token: "t".repeat(32) });
      if (e.kind !== "open" || runs.answer === "none") return;
      const v = document.createElement("webview") as HTMLElement & { getWebContentsId(): number };
      v.setAttribute("partition", e.profile === "default" ? "persist:mafold-sites" : `persist:mafold-profile-${e.profile as string}`);
      v.setAttribute("src", e.url as string);
      // A background tab: laid out, drawn, and out of sight (the contract's
      // see-through), unless a test hides it otherwise.
      v.style.cssText = `position:fixed;left:0;top:0;width:800px;height:600px;display:flex;${runs.hide}`;
      // Its id is there by `dom-ready` (at `did-attach` it may not be yet).
      v.addEventListener(
        "dom-ready",
        () => {
          const id = v.getWebContentsId();
          tabs.set(id, v);
          host.browserRuns.tab(e.ask as string, runs.answer === "old" ? runs.old : id);
        },
        { once: true },
      );
      document.body.append(v);
    });
  });

const heard = () => l.page.evaluate(() => (window as unknown as { __runs: PageRuns }).__runs.heard.slice());
const keyFile = () => join(l.dirs.mafoldHome, "browser-door.json");
const readKey = (): { socket: string; token: string } | null => {
  try {
    return JSON.parse(readFileSync(keyFile(), "utf8")) as { socket: string; token: string };
  } catch {
    return null;
  }
};

/** What the agent's client hears, and how it says things. */
interface Client {
  s: Socket;
  lines: Array<Record<string, unknown>>;
  closed: () => boolean;
  send(o: unknown): void;
}

async function knock(): Promise<Client> {
  await expect.poll(() => readKey()).not.toBeNull();
  const key = readKey()!;
  const s = connect(key.socket);
  sockets.push(s);
  const lines: Array<Record<string, unknown>> = [];
  let closed = false;
  let buf = "";
  s.on("data", (d) => {
    buf += d.toString();
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      lines.push(JSON.parse(buf.slice(0, nl)) as Record<string, unknown>);
      buf = buf.slice(nl + 1);
    }
  });
  s.on("close", () => {
    closed = true;
  });
  s.on("error", () => {});
  const c: Client = { s, lines, closed: () => closed, send: (o) => s.write(`${JSON.stringify(o)}\n`) };
  c.send({ op: "hello", v: 1, token: key.token, agent: AGENT });
  await expect.poll(() => lines[0]?.ev).toBe("hello");
  return c;
}

let asked = 0;

/** Hand a program over: its run's id, once the door names it. */
async function start(c: Client, program: string, extra: Record<string, unknown> = {}): Promise<string> {
  const id = `r${(asked += 1)}`;
  c.send({ op: "run", id, program, ...extra });
  await expect.poll(() => c.lines.find((x) => x.ev === "run" && x.id === id)).toBeTruthy();
  return c.lines.find((x) => x.ev === "run" && x.id === id)!.run as string;
}

const doneOf = (c: Client, run: string) => c.lines.find((x) => x.ev === "done" && x.run === run);
async function done(c: Client, run: string, timeout = 30_000): Promise<Record<string, unknown>> {
  await expect.poll(() => doneOf(c, run), { timeout }).toBeTruthy();
  return doneOf(c, run)!;
}

/** Evaluate in the run's tab (the newest `<webview>` guest). */
const inTab = <T = unknown>(js: string): Promise<T> =>
  l.app.evaluate(({ webContents }, code) => {
    const guests = webContents.getAllWebContents().filter((w) => w.getType() === "webview");
    return guests.sort((a, b) => b.id - a.id)[0]!.mainFrame.executeJavaScript(code);
  }, js) as Promise<T>;

test("the door is open only while the page listens, and lets in only who has the key", async () => {
  l = await launch(origins.web, origins.api);
  await l.page.waitForSelector("#h");
  const caps = await l.page.evaluate(() => (window as unknown as { mafoldHost: { caps: string[] } }).mafoldHost.caps);
  expect(caps).toContain("browser-runs");
  await new Promise((r) => setTimeout(r, 300));
  expect(readKey()).toBeNull();

  await listen();
  const c = await knock();
  expect(c.lines[0]).toMatchObject({ ev: "hello", v: 1 });

  // The wrong key is shown the way out.
  const key = readKey()!;
  const wrong = connect(key.socket);
  sockets.push(wrong);
  let wrongSaid = "";
  wrong.on("data", (d) => (wrongSaid += d.toString()));
  wrong.on("error", () => {});
  wrong.write(`${JSON.stringify({ op: "hello", v: 1, token: "0".repeat(64), agent: AGENT })}\n`);
  await expect.poll(() => wrongSaid).toContain('"error":"hello"');

  // Nobody listens: the door shuts, and whoever was in goes.
  await l.page.evaluate(() => (window as unknown as { __runs: PageRuns }).__runs.off());
  await expect.poll(() => readKey()).toBeNull();
  await expect.poll(() => c.closed()).toBe(true);
});

// ops 12-21 「给agent要能创建tabStack的功能」: the page hears which stack each tab
// is for; one opened for none says nothing of it.
test("a tab opened for a tab stack says its name to the page", async () => {
  await open();
  const c = await knock();
  const site = `${origins.api}/agent-site`;
  const run = await start(
    c,
    `await browser.open(${JSON.stringify(site)}, { stack: " Tokyo\\n flights " });
     await browser.open(${JSON.stringify(site)});
     return (await browser.tabs()).length;`,
  );
  const d = await done(c, run);
  expect(d, JSON.stringify(d)).toMatchObject({ ok: true, value: 2 });
  const opens = (await heard()).filter((e) => e.kind === "open");
  expect(opens.map((e) => e.stack)).toEqual(["Tokyo flights", undefined]);
});

// ops 12-27 「我希望mafold browser use可以用这些mafold://」: a file or an app opens
// in a tab of the run's, on our page for it, signed in as the person — that page
// alone: with the person's sign-in lent to every tab, Mafold itself stays shut.
test("a program opens a mafold:// file or app and works in it, and nothing else of Mafold", async () => {
  await open();
  await l.page.evaluate(() => {
    const host = (window as unknown as { mafoldHost: { setSiteSignIn(s: unknown): void } }).mafoldHost;
    const me = { token: "l".repeat(32), username: "ops", userId: "u1" };
    host.setSiteSignIn({ lend: { session: { userId: me.userId, username: me.username, token: me.token }, accounts: [me] }, skipProfiles: [] });
  });
  const c = await knock();
  const id = "11111111-2222-4333-8444-555555555555";
  const file = `mafold://file/${id}/${id}/2`;
  const run = await start(
    c,
    `const no = async (f) => { try { await f(); return "went"; } catch (e) { return e.code + ": " + e.message; } };
     const tab = await browser.open(${JSON.stringify(`${file}#page=3`)});
     // Open is drawn: what its frame shows late is there, with no wait.
     const saw = await tab.look();
     await tab.click("Press here");
     const pressed = (await tab.read()).text.includes("Place pressed");
     await tab.click("The app");
     let tabs = [];
     for (let i = 0; i < 50 && tabs.length < 2; i++) { await sleep(100); tabs = await browser.tabs(); }
     await tabs[1].wait("Opened as ops", { timeout: 5000 });
     // An app, or an HTML file, is a frame there: its words are the page's.
     const framed = await tabs[1].wait("Said in the frame", { timeout: 5000 });
     const app = await tabs[1].read();
     const appLook = (await tabs[1].look()).text;
     const went = await tab.goto("mafold://space/@ops/docs/my%20notes.md");
     const link = await tab.goto(${JSON.stringify(`${origins.web}/open/${file.slice(9)}`)});
     const gone = await no(() => browser.open(${JSON.stringify(file.replace(/2$/, "9"))}));
     const left = (await browser.tabs()).length;
     const chat = await no(() => tab.goto("mafold://app#${id}"));
     const channel = await no(() => browser.open("mafold://channel/${id}/${id}"));
     const settings = await no(() => browser.open("mafold://settings"));
     const inside = await no(() => tab.goto(${JSON.stringify(`${origins.web}/app#open/place/${id}`)}));
     const odd = await no(() => browser.open("mafold://teapot/1"));
     await tab.goto(${JSON.stringify(`${origins.web}/agent-near`)});
     const mafold = await no(() => tab.click("Near field"));
     return { saw: { url: saw.url, title: saw.title, text: saw.text }, pressed, framed, appLook, inside, app: { url: app.url, text: app.text }, went, link, gone, left, chat, channel, settings, odd, mafold };`,
  );
  const d = await done(c, run);
  expect(d, JSON.stringify(d)).toMatchObject({ ok: true });
  const v = d.value as Record<string, unknown> & { saw: { text: string }; app: { text: string } };
  expect(v.saw).toMatchObject({ url: file, title: "2" });
  // Handed to that page, not left where the site's other tabs would find it:
  // what is there is what every tab was lent.
  expect(v.saw.text).toContain("Opened as ops");
  expect(v.saw.text).toContain("Said in the frame");
  expect(v.saw.text).toContain('kept ["mafold.session.v1"]');
  expect(v).toMatchObject({ pressed: true, left: 2, app: { url: "mafold://app/mafold/flow" }, went: { url: "mafold://space/@ops/docs/my%20notes.md", title: "my notes.md" }, link: { url: file } });
  expect(v.app.text).toContain("Opened as ops");
  expect(v.app.text).toContain("Said in the frame");
  expect(v.appLook).toContain("Said in the frame");
  expect(v.framed).toBe(true);
  expect(v.inside).toMatch(/^refused: an agent's tab opens a Mafold file or app/);
  expect(v.gone).toBe("missing: not there, or not shared with the person");
  expect(v.chat).toMatch(/^refused: a chat doesn't open/);
  expect(v.channel).toMatch(/^refused: a chat doesn't open/);
  expect(v.settings).toMatch(/^refused: an agent's tab opens a Mafold file or app/);
  expect(v.odd).toMatch(/^refused: mafold:\/\/teapot\/1 isn't an address/);
  expect(v.mafold).toMatch(/^mafold: /);
  expect((await heard()).filter((e) => e.kind === "place").map((e) => e.place)).toEqual([file, "mafold://app/mafold/flow", "mafold://space/@ops/docs/my%20notes.md", file, file.replace(/2$/, "9")]);
});

test("a mafold:// address is refused where nobody answers for it, and a site can't open one as the person", async () => {
  await open();
  await l.page.evaluate(() => ((window as unknown as { __runs: PageRuns }).__runs.answer = "none"));
  const c = await knock();
  const d = await done(c, await start(c, `try { await browser.open("mafold://app/mafold/flow"); } catch (e) { return e.code + ": " + e.message; }`));
  expect(d.value).toMatch(/^refused: the app's page doesn't open mafold:\/\/ addresses/);
  // The person's own tab, or a card's, on the same page: nobody.
  const said = await l.page.evaluate(
    (url) =>
      new Promise<string>((done) => {
        const v = document.createElement("webview") as HTMLElement & { getTitle(): string };
        v.setAttribute("partition", "persist:mafold-sites");
        v.setAttribute("src", url);
        v.addEventListener("dom-ready", () => done("up"), { once: true });
        v.id = "own";
        document.body.append(v);
      }),
    `${origins.web}/open/app/mafold/flow`,
  );
  expect(said).toBe("up");
  const text = await l.app.evaluate(async ({ webContents }) => {
    const v = webContents.getAllWebContents().find((w) => w.getType() === "webview" && w.getURL().includes("/open/"))!;
    return (await v.mainFrame.executeJavaScript("document.body.innerText")) as string;
  });
  expect(text).toContain("Opened as nobody");
});

// ops 12-22 「不管什么tabs agent都能关」: the program hears every tab open, the
// person's too, and closes the ones it names; what the page says is cleaned.
test("a program sees the tabs open in the app, and closes any of them", async () => {
  await open();
  await l.page.evaluate(() => {
    type Row = { tabs: Array<Record<string, unknown>>; closed: number };
    const host = (window as unknown as { mafoldHost: { on(n: string, cb: (e: Record<string, unknown>) => void): () => void; browserRuns: { row(ask: string, row: Row): void } } }).mafoldHost;
    let tabs: Row["tabs"] = [1, 2, 3].map((n) => ({ id: `site:${n}`, kind: "site", url: `https://${n}.example/`, title: `${n}`, ...(n === 2 ? { by: "opsdu:claude-code", odd: 1 } : {}) }));
    host.on("browser-runs", (e) => {
      if (e.kind !== "row") return;
      const was = tabs.length;
      tabs = tabs.filter((t) => !(e.close as string[] | undefined)?.includes(t.id as string));
      host.browserRuns.row(e.ask as string, { tabs, closed: was - tabs.length });
    });
  });
  const c = await knock();
  const d = await done(c, await start(c, `const row = await browser.row(); const n = [await browser.close(row[0]), await browser.close(["site:3", "gone"])]; return { row, n, left: (await browser.row()).map((t) => t.id) };`));
  expect(d, JSON.stringify(d)).toMatchObject({ ok: true, value: { n: [1, 1], left: ["site:2"] } });
  expect((d.value as { row: unknown[] }).row[1]).toEqual({ id: "site:2", kind: "site", url: "https://2.example/", title: "2", by: AGENT });
});

// ops 12-22: an agent that worked a site a step at a time left ten tabs of it,
// one a run. The next run takes the tab back as it is: what was typed is still
// there, and it still works in it.
test("a run hears which tabs it leaves, and the next takes one back as it was", async () => {
  await open();
  // The page's half: its row is the tabs it made, and it gives one back.
  await l.page.evaluate((agent) => {
    type Row = { tabs: Array<Record<string, unknown>>; closed: number };
    const host = (window as unknown as { mafoldHost: { on(n: string, cb: (e: Record<string, unknown>) => void): () => void; browserRuns: { row(ask: string, row: Row): void; tab(ask: string, tab: number | null): void } } }).mafoldHost;
    const w = window as unknown as { __tabs: Map<number, HTMLElement> };
    host.on("browser-runs", (e) => {
      const ids = [...w.__tabs.keys()];
      const url = (n: number) => (w.__tabs.get(n) as HTMLElement & { getURL(): string }).getURL();
      const busy = (window as unknown as { __busy?: boolean }).__busy;
      if (e.kind === "row") host.browserRuns.row(e.ask as string, { closed: 0, tabs: [...ids.map((n) => ({ id: `site:${n}`, kind: "site", url: url(n), title: "", by: agent, ...(busy ? { busy: true } : {}) })), { id: "site:mine", kind: "site", url: "https://mine.example/", title: "" }] });
      if (e.kind === "resume") host.browserRuns.tab(e.ask as string, Number(String(e.tab).slice(5)));
    });
  }, AGENT);
  const c = await knock();
  const first = await start(c, `const tab = await browser.open(${JSON.stringify(`${origins.api}/agent-site`)}); await tab.click("Press me"); return tab.id;`);
  const d1 = await done(c, first);
  expect(d1, JSON.stringify(d1)).toMatchObject({ ok: true });
  const id = d1.value as number;
  const logs = c.lines.filter((x) => x.ev === "log" && x.run === first).map((x) => String(x.text));
  expect(logs).toEqual([expect.stringContaining(`tabs you have open here (1): site:${id} ${origins.api}/agent-site. Next time browser.resume("site:${id}")`)]);

  // Straight after, and by another run: the same page, pressed twice now.
  const again = await start(
    c,
    `const tab = await browser.resume("site:${id}");
     await tab.click("Press me");
     const no = [];
     for (const other of ["site:mine", "site:gone"]) await browser.resume(other).catch((e) => no.push(e.code));
     await tab.shot("again");
     return { id: tab.id, tabs: (await browser.tabs()).length, no };`,
  );
  const d2 = await done(c, again);
  expect(d2, JSON.stringify(d2)).toMatchObject({ ok: true, value: { id, tabs: 1, no: ["refused", "closed"] } });
  expect(await inTab("window.__pressed")).toBe(2);
  expect((await heard()).filter((e) => e.kind === "open")).toHaveLength(1);

  // 12-23: the tab it is working in, taken from the row, is its own — as many
  // times as it asks — while another run's stays that run's.
  const busy = (on: boolean) => l.page.evaluate((b) => void ((window as unknown as { __busy: boolean }).__busy = b), on);
  await busy(true);
  const other = await start(c, `await browser.resume("site:${id}"); console.log("has it"); await sleep(60000);`);
  await expect.poll(() => c.lines.some((e) => e.ev === "log" && e.run === other && e.text === "has it")).toBe(true);
  const own = await start(
    c,
    `const tab = await browser.open(${JSON.stringify(`${origins.api}/agent-site`)});
     const same = await browser.resume("site:" + tab.id);
     await same.click("Press me");
     const no = await browser.resume("site:${id}").then(() => "got it", (e) => e.code + ": " + e.message);
     return { same: same === tab, tabs: (await browser.tabs()).length, no };`,
  );
  const d3 = await done(c, own);
  expect(d3, JSON.stringify(d3)).toMatchObject({ ok: true, value: { same: true, tabs: 1, no: expect.stringContaining("refused: another run of yours has that tab now") } });
  c.send({ op: "stop", run: other });
  await done(c, other);
  await busy(false);

  // A page that hands over a tab of the person's for the one asked: refused.
  const theirs = await l.page.evaluate(
    (src) =>
      new Promise<number>((resolve) => {
        const v = document.createElement("webview") as HTMLElement & { getWebContentsId(): number };
        v.setAttribute("partition", "persist:mafold-sites");
        v.setAttribute("src", src);
        v.style.cssText = "position:fixed;left:0;top:0;width:400px;height:300px;display:flex";
        v.addEventListener(
          "dom-ready",
          () => {
            const n = v.getWebContentsId();
            (window as unknown as { __tabs: Map<number, HTMLElement> }).__tabs.set(n, v);
            resolve(n);
          },
          { once: true },
        );
        document.body.append(v);
      }),
    `${origins.api}/agent-site`,
  );
  const swap = await start(c, `try { await browser.resume("site:${theirs}"); return "got it"; } catch (e) { return e.code; }`);
  expect(await done(c, swap)).toMatchObject({ ok: true, value: "tab" });
});

// A tab put to rest (site-rest) has its scripts paused by the debugger: taken
// back, they run, and the run works in it.
test("a tab gone still wakes when a run takes it back", async () => {
  await open();
  await l.page.evaluate((agent) => {
    const host = (window as unknown as { mafoldHost: { on(n: string, cb: (e: Record<string, unknown>) => void): () => void; browserRuns: { row(ask: string, row: unknown): void; tab(ask: string, tab: number | null): void } } }).mafoldHost;
    host.on("browser-runs", (e) => {
      const ids = [...(window as unknown as { __tabs: Map<number, HTMLElement> }).__tabs.keys()];
      if (e.kind === "row") host.browserRuns.row(e.ask as string, { closed: 0, tabs: ids.map((n) => ({ id: `site:${n}`, kind: "site", url: "https://a.example/", title: "", by: agent })) });
      if (e.kind === "resume") host.browserRuns.tab(e.ask as string, Number(String(e.tab).slice(5)));
    });
  }, AGENT);
  const c = await knock();
  const id = (await done(c, await start(c, `return (await browser.open(${JSON.stringify(`${origins.api}/agent-site`)})).id;`))).value as number;
  const still = await l.page.evaluate((n) => (window as unknown as { mafoldHost: { freezeSite(tab: number, on: boolean): Promise<boolean> } }).mafoldHost.freezeSite(n, true), id);
  expect(still).toBe(true);
  const d = await done(c, await start(c, `const tab = await browser.resume("site:${id}"); await tab.click("Press me"); return (await tab.read()).text.length > 0;`));
  expect(d, JSON.stringify(d)).toMatchObject({ ok: true, value: true });
  expect(await inTab("window.__pressed")).toBe(1);
});

// A profile of the agent's own: made on macOS, where Mafold's profiles are;
// said plainly not to be there elsewhere, and nothing runs.
test("an agent's own profile: made once and used again, or refused where there are none", async () => {
  await open();
  const c = await knock();
  const program = `const t = await browser.open(${JSON.stringify(`${origins.api}/agent-site`)}); return t.id;`;
  if (process.platform !== "darwin") {
    c.send({ op: "run", id: "own", program, profile: "own" });
    await expect.poll(() => c.lines.find((x) => x.ev === "error")).toMatchObject({ error: "profile", id: "own" });
    expect((await heard()).filter((e) => e.kind === "open")).toEqual([]);
    return;
  }
  for (let i = 0; i < 2; i++) expect(await done(c, await start(c, program, { profile: "own" }))).toMatchObject({ ok: true });
  const used = (await heard()).filter((e) => e.kind === "open").map((e) => e.profile as string);
  expect(used[0]).toMatch(/^p-[0-9a-f]{8}$/);
  expect(used[1]).toBe(used[0]);
});

// ops 12-26 「当他操作browser的时候 经常我打字会被中断」: Chromium gives the
// keyboard to the tab a press lands in. The person's box keeps it — caret and
// all, the page none the wiser — while every way a run presses still works.
for (const box of ["textarea", "editable", "a site of theirs"] as const) {
  test(`a run's presses leave the person's keyboard where it is: ${box}`, async () => {
    await open();
    await l.page.evaluate(
      ({ kind, src }) =>
        new Promise<void>((resolve) => {
          const el = document.createElement(kind === "textarea" ? "textarea" : kind === "editable" ? "div" : "webview");
          el.id = "mine";
          el.style.cssText = "position:fixed;left:0;top:620px;width:400px;height:60px;display:flex";
          const w = window as unknown as { __lost: number };
          w.__lost = 0;
          const ready = () => {
            el.focus();
            for (const on of [el, window]) on.addEventListener("blur", () => (w.__lost += 1));
            resolve();
          };
          if (kind === "a site of theirs") {
            el.setAttribute("partition", "persist:mafold-sites");
            el.setAttribute("src", src);
            el.addEventListener("dom-ready", ready, { once: true });
          } else if (kind === "editable") {
            el.contentEditable = "true";
            el.textContent = "half a word";
          } else (el as HTMLTextAreaElement).value = "half a word";
          document.body.append(el);
          if (kind === "a site of theirs") return;
          ready();
          if (kind === "editable") getSelection()!.collapse(el.firstChild, 4);
          else (el as HTMLTextAreaElement).setSelectionRange(4, 4);
        }),
      { kind: box, src: `${origins.api}/third` },
    );
    const c = await knock();
    const run = await start(
      c,
      `const tab = await browser.open(${JSON.stringify(`${origins.api}/agent-site`)});
       await tab.click("Press me");
       await tab.key("Space");
       await tab.fill("Your name", "hello");
       await tab.type(" you");
       const at = (await tab.look()).items.find((i) => i.name === "Press me");
       const mouse = (type) => tab.cdp("Input.dispatchMouseEvent", { type, x: at.x + 5, y: at.y + 5, button: "left", clickCount: 1 });
       await mouse("mousePressed");
       await mouse("mouseReleased");
       await tab.click("Your name");
       await tab.cdp("Input.insertText", { text: "!" });
       await tab.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "k", text: "k" });
       await tab.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "k" });
       await tab.key("Backspace");`,
    );
    const d = await done(c, run);
    expect(d, JSON.stringify(d)).toMatchObject({ ok: true });
    expect(await inTab("[window.__pressed, document.getElementById('name').value].join()")).toMatch(/^3,(?=.*!)(?=.*hello)(?=.*you)[^k]*$/);
    const at = () =>
      l.page.evaluate(() => {
        const a = document.activeElement as HTMLTextAreaElement;
        return { on: a.id || a.tagName, text: a.value ?? a.textContent, lost: (window as unknown as { __lost: number }).__lost, caret: a.tagName === "TEXTAREA" ? a.selectionStart : getSelection()!.anchorOffset };
      });
    expect(await at()).toEqual({ on: "mine", text: box === "a site of theirs" ? "" : "half a word", lost: 0, caret: box === "a site of theirs" ? expect.any(Number) : 4 });
  });
}

test("a run types in a frame from another site while the person's box has the keyboard", async () => {
  await open();
  await l.page.evaluate(() => {
    const el = document.createElement("textarea");
    el.id = "mine";
    document.body.append(el);
    el.focus();
  });
  const c = await knock();
  // By way of another page: a frame from another site in a first page hangs
  // under Playwright.
  const run = await start(
    c,
    `const tab = await browser.open(${JSON.stringify(`${origins.api}/third`)});
     await tab.goto(${JSON.stringify(`${origins.api}/agent-frames`)});
     await tab.wait(500);
     await tab.click("Card email");
     await tab.type("a@b.c");
     await tab.cdp("Input.insertText", { text: "!" });
     await tab.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "k", text: "k" });
     await tab.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "k" });
     await tab.click("Far button");
     return (await tab.look()).items.map((i) => i.name);`,
  );
  const d = await done(c, run);
  expect(d, JSON.stringify(d)).toMatchObject({ ok: true, value: expect.arrayContaining(["Far pressed"]) });
  const typed = await l.app.evaluate(async ({ webContents }) => {
    const tab = webContents.getAllWebContents().filter((w) => w.getType() === "webview").sort((a, b) => b.id - a.id)[0]!;
    const far = tab.mainFrame.framesInSubtree.find((f) => f.url.endsWith("/agent-far"))!;
    return far.executeJavaScript("document.querySelector('input').value") as Promise<string>;
  });
  expect(typed).toBe("a@b.c!k");
  expect(await l.page.evaluate(() => [document.activeElement!.id, (document.getElementById("mine") as HTMLTextAreaElement).value])).toEqual(["mine", ""]);
});

test("a press waits for the word the person's input method is composing, and for a pause in their typing", async () => {
  await open();
  await l.page.evaluate(() => {
    const el = document.createElement("textarea");
    el.id = "mine";
    document.body.append(el);
    el.focus();
  });
  const c = await knock();
  const ime = await l.page.context().newCDPSession(l.page);
  const value = () => l.page.evaluate(() => (document.getElementById("mine") as HTMLTextAreaElement).value);
  await l.page.keyboard.press("x");
  await ime.send("Input.imeSetComposition", { text: "ni", selectionStart: 2, selectionEnd: 2 });
  const run = await start(c, `const tab = await browser.open(${JSON.stringify(`${origins.api}/agent-site`)}); console.log("open"); await tab.click("Press me");`);
  await expect.poll(() => c.lines.some((x) => x.ev === "log" && x.text === "open")).toBe(true);
  await new Promise((r) => setTimeout(r, 1000));
  expect(await inTab("window.__pressed | 0")).toBe(0);
  await ime.send("Input.imeSetComposition", { text: "nihao", selectionStart: 5, selectionEnd: 5 });
  await ime.send("Input.insertText", { text: "你好" });
  expect(await done(c, run)).toMatchObject({ ok: true });
  expect(await inTab("window.__pressed")).toBe(1);
  expect(await value()).toBe("x你好");
});

// A script can reach a page ahead of the press sent before it (a busy
// computer): where the keyboard is, is asked once the press has landed.
test("typing right after a press or a Tab into a password field is refused, however slow the page, awaited or not", async () => {
  await open();
  const c = await knock();
  const run = await start(
    c,
    `const tab = await browser.open(${JSON.stringify(`${origins.api}/agent-slow?20`)});
     const said = [];
     const type = () => tab.type("x").then(() => said.push("typed"), (e) => said.push(e.code));
     for (let i = 0; i < 12; i++) {
       await tab.click("Elsewhere");
       await tab.click("Password");
       await type();
       await tab.click("Elsewhere");
       await tab.key("Tab");
       await type();
       await tab.click("Elsewhere");
       tab.click("Password");
       await type();
     }
     await tab.fill("Your name", "hello");
     return said;`,
  );
  const d = await done(c, run);
  expect(d, JSON.stringify(d)).toMatchObject({ ok: true });
  expect(d.value).toEqual(Array(36).fill("password"));
  expect(await inTab("document.getElementById('secret').value")).toBe("");
  expect(await inTab("document.getElementById('name').value")).toBe("hello");
});

test("a program opens a tab in the background and works in it: real presses and typing, never a password field", async () => {
  await open();
  const c = await knock();
  const site = `${origins.api}/agent-site`;
  const run = await start(
    c,
    `const tab = await browser.open(${JSON.stringify(site)});
     const seen = await tab.look();
     console.log("looked", seen.title);
     await tab.click("Press me");
     await tab.fill("Your name", "hello");
     let password = "typed";
     try { await tab.fill("Password", "hunter2"); } catch (e) { password = e.code; }
     let typed = "typed";
     await tab.click("Password");
     try { await tab.type("hunter2"); } catch (e) { typed = e.code; }
     const shot = await tab.shot("after");
     let cookies = "read";
     try { await tab.cdp("Network.getAllCookies"); } catch (e) { cookies = e.code; }
     const tree = await tab.cdp("Accessibility.getFullAXTree");
     const page = await tab.read();
     return { id: tab.id, names: seen.items.map((i) => i.role + " " + i.name), password, typed, shot, cookies, nodes: tree.nodes.length > 0, text: page.text.includes("Play with me") };`,
  );
  const d = await done(c, run);
  expect(d, JSON.stringify(d)).toMatchObject({ ok: true });
  const v = d.value as Record<string, unknown>;
  expect(v.names).toEqual(expect.arrayContaining(["button Press me", "text Your name", "password Password"]));
  expect(v).toMatchObject({ password: "password", typed: "password", cookies: "refused", nodes: true, text: true });
  expect(v.shot).toMatchObject({ name: "after" });

  // What the site saw: a real press, the name typed, the password untouched.
  expect(await inTab("window.__pressed")).toBe(1);
  expect(await inTab("document.getElementById('press').dataset.trusted")).toBe("true");
  expect(await inTab("document.getElementById('name').value")).toBe("hello");
  expect(await inTab("document.getElementById('secret').value")).toBe("");

  // What the agent got: its log, a picture, how the run went.
  expect(c.lines.find((x) => x.ev === "log")).toMatchObject({ run, text: "looked fixture" });
  const shot = c.lines.find((x) => x.ev === "shot") as { name: string; jpeg: string };
  expect(shot.name).toBe("after");
  expect(Buffer.from(shot.jpeg, "base64").subarray(0, 2).toString("hex")).toBe("ffd8");
  expect(c.lines.filter((x) => x.ev === "state").map((x) => x.state)).toEqual(["working"]);

  // What the page heard: the ask, and the run's states with its tab.
  const h = await heard();
  const ask = h.find((e) => e.kind === "open")!;
  expect(ask).toMatchObject({ run, agent: AGENT, profile: "default", url: site });
  const states = h.filter((e) => e.kind === "state");
  expect(states.at(-1)).toMatchObject({ run, state: "done", tabs: [v.id] });

  // The tab stays, the person's: no longer held, its debugger let go.
  await expect
    .poll(() => l.app.evaluate(({ webContents }, id) => webContents.fromId(id)?.debugger.isAttached(), v.id as number))
    .toBe(false);
});

test("a field is called what its label says: wrapped in one, pointed at by one, or by its name", async () => {
  await open();
  const c = await knock();
  const run = await start(
    c,
    `const tab = await browser.open(${JSON.stringify(origins.api + "/agent-form")});
     const before = (await tab.look()).items.map((i) => i.role + " " + i.name);
     await tab.fill("Customer name:", "Ops");
     await tab.fill("Telephone", "555");
     await tab.fill("E-mail address", "ops@example.com");
     await tab.fill("coupon", "FREE");
     await tab.click("Thick crust");
     const after = (await tab.look()).items.map((i) => i.role + " " + i.name);
     await tab.click("Submit order");
     return { before, after };`,
  );
  const d = await done(c, run);
  expect(d, JSON.stringify(d)).toMatchObject({ ok: true });
  const v = d.value as { before: string[]; after: string[] };
  expect(v.before).toEqual([
    "text Customer name:",
    "tel Telephone",
    "text E-mail address",
    "select Size = Small",
    "radio Thin crust",
    "radio Thick crust",
    "text coupon",
    "submit Submit order",
  ]);
  expect(v.after).toContain("radio Thick crust = checked");
  await expect.poll(() => inTab("JSON.stringify(window.__sent || null)")).toBe(JSON.stringify({ custname: "Ops", custtel: "555", custemail: "ops@example.com", size: "Small", crust: "thick", coupon: "FREE" }));
});

test("a program uploads the files its run was given, and no other: whichever input asks, no dialog for the person", async () => {
  await open();
  const dir = mkdtempSync(join(tmpdir(), "mafold-upload-"));
  const file = (name: string, text: string) => (writeFileSync(join(dir, name), text), join(dir, name));
  const files = [file("a.txt", "one"), file("b.txt", "two")];
  const other = file("secret.txt", "not yours");
  const c = await knock();
  const run = await start(
    c,
    // The frames after our session is on the tab, as in the test below.
    `const tab = await browser.open(${JSON.stringify(origins.api + "/third")});
     await tab.goto(${JSON.stringify(origins.api + "/agent-upload")});
     const code = (p) => p.then(() => "done", (e) => e.code + ": " + e.message);
     await tab.wait("Browse files");
     await tab.click("Browse files");
     await tab.upload("Browse files", "a.txt");
     await tab.upload("Your photo", ${JSON.stringify(files[1])});
     await tab.upload("Your CV", "a.txt");
     await tab.upload("Attachments", ["a.txt", "b.txt"]);
     const listed = (await tab.look()).items.map((x) => x.role + " " + x.name.replace(/ = .*/, ""));
     for (let i = 0; i < 40 && !(await tab.look()).items.some((x) => x.name.startsWith("Far file")); i++) await sleep(250);
     await tab.upload("Far file", "b.txt");
     const refused = [
       await code(tab.upload("Browse files", ["a.txt", "b.txt"])),
       await code(tab.upload("Nothing here", "a.txt")),
       await code(tab.upload("Browse files", ${JSON.stringify(other)})),
       await code(tab.cdp("DOM.setFileInputFiles", { files: [${JSON.stringify(other)}] })),
     ];
     await sleep(300);
     const said = (await tab.look()).items.map((x) => x.name).filter((n) => n.startsWith("far got"));
     await browser.ask("yours");
     return { refused, said, listed };`,
    { files },
  );
  expect(c.lines.find((x) => x.ev === "run" && x.run === run)).toMatchObject({ files: 2 });
  await expect.poll(() => c.lines.some((x) => x.ev === "state" && x.state === "needs-you") || !!doneOf(c, run), { timeout: 45_000 }).toBeTruthy();
  expect(doneOf(c, run), JSON.stringify(doneOf(c, run))).toBeUndefined();
  expect(await inTab("window.__took")).toEqual({ made: ["a.txt=one"], label: ["b.txt=two"], clipped: ["a.txt=one"], many: ["a.txt=one", "b.txt=two"] });
  // The press that wasn't an upload: no dialog, and the program hears how.
  expect(c.lines.filter((x) => x.ev === "log").map((x) => x.text)).toEqual([expect.stringContaining("tab.upload(")]);

  // While the tab is the person's, a page that asks for a file asks them:
  // handing back takes the dialogs again, which it does by the same switch.
  await l.app.evaluate(({ webContents }) => {
    const g = globalThis as unknown as { __switch: unknown[] };
    g.__switch = [];
    const tab = webContents.getAllWebContents().filter((w) => w.getType() === "webview").sort((a, b) => b.id - a.id)[0];
    const real = tab.debugger.sendCommand.bind(tab.debugger);
    tab.debugger.sendCommand = (method, params, session) => {
      if (method === "Page.setInterceptFileChooserDialog") g.__switch.push([(params as { enabled: boolean }).enabled, !!session]);
      return real(method, params, session);
    };
  });
  const control = (to: string) => l.page.evaluate(([id, who]) => (window as unknown as { mafoldHost: { browserRuns: { control(run: string, to: string): void } } }).mafoldHost.browserRuns.control(id, who), [run, to]);
  await control("agent");
  const d = await done(c, run);
  const v = d.value as { refused: string[]; said: string[]; listed: string[] };
  expect(v.listed.slice(0, 5)).toEqual(["button Browse files", "file Your photo", "file Your CV", "file Attachments", "button Nothing here"]);
  expect(v.said).toEqual(["far got b.txt=two"]);
  expect(v.refused).toEqual([
    expect.stringContaining("takes one file here"),
    expect.stringContaining("didn't make the page ask for a file"),
    expect.stringMatching(/^missing: .*a\.txt, b\.txt/),
    expect.stringContaining("refused: "),
  ]);
  expect(await l.app.evaluate(() => (globalThis as unknown as { __switch: unknown[] }).__switch)).toEqual([[true, false], [true, true]]);
});

// ops 12-28 「browser use如果操作的是那种selectbox 即使desk在后台 依旧会冒出来」: a
// list's options, a calendar and a palette are windows of their own, over
// whatever the person is doing.
test("no press or key of a run opens a list, a calendar or a palette; it sets them instead, and the person's own press opens them", async () => {
  await open();
  await l.app.evaluate(({ Menu }) => {
    const g = globalThis as unknown as { __menus: number };
    g.__menus = 0;
    Menu.prototype.popup = () => void (g.__menus += 1);
  });
  const menus = () => l.app.evaluate(() => (globalThis as unknown as { __menus: number }).__menus);
  const c = await knock();
  const run = await start(
    c,
    `const tab = await browser.open(${JSON.stringify(`${origins.api}/agent-lists`)});
     const why = async (f) => { try { await f(); return "done"; } catch (e) { return e.code + ": " + e.message; } };
     let items = [];
     for (let i = 0; i < 50 && !items.some((x) => x.name.startsWith("Far list")); i++) { await sleep(100); items = (await tab.look()).items; }
     const of = (name) => items.find((i) => i.name.startsWith(name));
     const size = items.find((i) => i.role === "select");
     await tab.click(size.ref);
     await sleep(200);
     await tab.key("Space");
     await tab.key("Enter");
     await tab.key("ArrowDown");
     await sleep(200);
     const byKey = (await tab.look()).items.find((i) => i.role === "select").name;
     for (const type of ["mousePressed", "mouseReleased"]) await tab.cdp("Input.dispatchMouseEvent", { type, x: size.x + 20, y: size.y + 10, button: "left", clickCount: 1 });
     await sleep(200);
     for (const type of ["mousePressed", "mouseReleased"]) await tab.cdp("Input.dispatchMouseEvent", { type, x: size.x + 20, y: size.y + 10, button: "right", clickCount: 1 });
     await sleep(200);
     const day = of("Day");
     for (const type of ["mousePressed", "mouseReleased"]) await tab.cdp("Input.dispatchMouseEvent", { type, x: day.x + day.w - 14, y: day.y + 18, button: "left", clickCount: 1 });
     await sleep(200);
     await tab.key("Space");
     await tab.click(of("Colour").ref);
     await sleep(200);
     await tab.click("Pick a colour");
     await sleep(200);
     await tab.click(of("Far list").ref);
     await sleep(400);
     const far = { options: of("Far list").options, set: await tab.select("Far list", "Far away") };
     const small = await tab.select("Size", "small");
     await tab.fill("Size", "Large");
     await tab.fill("Day", "2026-12-31");
     await tab.fill("Colour", "#ff8800");
     const no = [await why(() => tab.select("Size", "Huge")), await why(() => tab.select("Size", "Medium")), await why(() => tab.fill("Day", "31.12.2026")), await why(() => tab.select("Pick a colour", "Red"))];
     await browser.ask("yours");
     return { options: size.options, byKey, far, small, no };`,
  );
  const waits = () => c.lines.some((x) => x.ev === "state" && x.state === "needs-you");
  await expect.poll(() => waits() || !!doneOf(c, run), { timeout: 45_000 }).toBeTruthy();
  expect(doneOf(c, run), JSON.stringify(doneOf(c, run))).toBeUndefined();
  const inFar = <T,>(js: string) =>
    l.app.evaluate(({ webContents }, code) => {
      const tab = webContents.getAllWebContents().filter((w) => w.getType() === "webview").sort((a, b) => b.id - a.id)[0]!;
      return tab.mainFrame.framesInSubtree.find((f) => f.url.endsWith("-far"))!.executeJavaScript(code);
    }, js) as Promise<T>;
  expect(await menus()).toBe(0);
  expect(await inTab("window.__opened")).toEqual([]);
  expect(await inFar("window.__opened")).toEqual([]);
  expect(await inTab("[size.value, day.value, hue.value]")).toEqual(["l", "2026-12-31", "#ff8800"]);
  // The page hears the presses, and each thing set.
  expect(await inTab("window.__heard.filter((h) => h.startsWith('mousedown')).length")).toBeGreaterThanOrEqual(4);
  expect(await inTab("window.__heard.filter((h) => h.startsWith('change'))")).toEqual(["change l", "change s", "change l", "change 2026-12-31", "change #ff8800"]);
  expect(c.lines.filter((x) => x.ev === "log").map((x) => x.text)).toEqual([expect.stringContaining("tab.select("), expect.stringContaining("tab.select(")]);

  // The tab is the person's now: their press opens it, and once the run is
  // over too. (On a Mac the open list holds the app until it is picked from.)
  const press = (button: "left" | "right" = "left") =>
    l.app.evaluate(({ webContents }, button) => {
      const tab = webContents.getAllWebContents().filter((w) => w.getType() === "webview").sort((a, b) => b.id - a.id)[0]!;
      const real = Object.getPrototypeOf(tab).sendInputEvent.bind(tab);
      return tab.mainFrame.executeJavaScript("(() => { window.__opened = []; const r = size.getBoundingClientRect(); return [Math.round(r.x + 20), Math.round(r.y + 10)]; })()").then((at) => {
        const [x, y] = at as [number, number];
        for (const type of ["mouseDown", "mouseUp"]) real({ type, x, y, button, clickCount: 1 });
      });
    }, button);
  await expect.poll(async () => (await press("right"), await new Promise((r) => setTimeout(r, 150)), menus())).toBeGreaterThan(0);
  if (process.platform !== "darwin") {
    await expect.poll(async () => (await press(), await new Promise((r) => setTimeout(r, 150)), inTab("window.__opened"))).toEqual(["size"]);
    await inTab("size.blur()");
  }
  await l.page.evaluate((id) => (window as unknown as { mafoldHost: { browserRuns: { control(run: string, to: string): void } } }).mafoldHost.browserRuns.control(id, "agent"), run);
  const d = await done(c, run);
  expect(d, JSON.stringify(d)).toMatchObject({ ok: true });
  expect(d.value).toEqual({
    options: ["Small", "Medium", "Large"],
    byKey: "Size = l",
    far: { options: ["Near", "Far away"], set: { value: "Far away", label: "Far away" } },
    small: { value: "s", label: "Small" },
    no: [
      'missing: "Size" has no option "Huge"; it has: Small | Medium | Large',
      'failed: "Medium" can\'t be set now: the page has it disabled',
      'failed: "Day" is a date field, and "31.12.2026" isn\'t one: write it as 2026-12-31',
      'failed: "Pick a colour" is a <button>, not a <select>: click it, then click the option',
    ],
  });
  if (process.platform !== "darwin") await expect.poll(async () => (await press(), await new Promise((r) => setTimeout(r, 150)), inTab("window.__opened"))).toEqual(["size"]);
});

test("a look reaches into open shadow roots and every frame, and its refs and words act there — in a tab held out of sight", async () => {
  await open();
  // Every frame's navigation, for the dump below (12-20: GitHub's Linux runner only).
  await l.app.evaluate(({ app }) => {
    const g = globalThis as unknown as { __nav: string[] };
    g.__nav = [];
    const t0 = Date.now();
    app.on("web-contents-created", (_e, wc) => {
      const say = (s: string) => g.__nav.push(`+${Date.now() - t0}ms wc${wc.id} ${s}`);
      wc.on("did-start-navigation", (d) => say(`start ${d.isMainFrame ? "main" : "sub"} ${d.url}`));
      wc.on("did-frame-navigate", (_x, url, code, _t, main) => say(`navigated ${main ? "main" : "sub"} ${url} ${code}`));
      wc.on("did-fail-provisional-load", (_x, code, desc, url, main) => say(`FAIL provisional ${main ? "main" : "sub"} ${url} ${code} ${desc}`));
      wc.on("did-fail-load", (_x, code, desc, url, main) => say(`FAIL ${main ? "main" : "sub"} ${url} ${code} ${desc}`));
      wc.on("did-frame-finish-load", (_x, main) => say(`finished ${main ? "main" : "sub"}`));
      wc.on("did-finish-load", () => say("load event"));
    });
  });
  const c = await knock();
  // A plain page first, the frames second: our protocol session is then on the
  // tab before the cross-site frame loads. Playwright is a second debugger that
  // pauses each new frame; ours attaching in the middle of that load drops its
  // paused session, nobody resumes the frame and the load never ends (12-22:
  // 14 of 63 on cicd). The app alone has no second debugger.
  const run = await start(
    c,
    `console.log("opening");
     const tab = await browser.open(${JSON.stringify(origins.api + "/third")});
     await tab.goto(${JSON.stringify(origins.api + "/agent-frames")});
     console.log("opened");
     let seen;
     for (let i = 0; i < 40; i++) { const t = Date.now(); seen = await tab.look(); console.log("look " + i + " " + (Date.now() - t) + "ms: " + seen.items.map((x) => x.ref + " " + x.name).join(", ")); if (seen.items.some((x) => x.name === "Near field")) break; await sleep(250); }
     const names = seen.items.map((x) => x.ref + " " + x.role + " " + x.name);
     await tab.fill("Shadow field", "s1"); console.log("filled shadow");
     await tab.click("Inner button"); console.log("clicked inner");
     await tab.fill("Card email", "ops@example.com"); console.log("filled card");
     await tab.fill("Near field", "n1"); console.log("filled near");
     await tab.click(seen.items.find((x) => x.name === "Far button").ref); console.log("clicked far");
     const after = (await tab.look()).items.map((x) => x.name);
     const far = seen.items.find((x) => x.name === "Card email");
     return { names, after, far };`,
  );
  // Where it stood if it never ends (12-20: hung on GitHub's runner, never on cicd).
  const d = await done(c, run).catch(async (e) => {
    const frames = await l.app.evaluate(({ webContents }) => {
      const g = webContents.getAllWebContents().filter((w) => w.getType() === "webview").sort((a, b) => b.id - a.id)[0];
      return g ? g.mainFrame.framesInSubtree.map((f) => `${f.url} ${f.origin} pid=${f.osProcessId} ${f.detached ? "detached" : ""}`) : [];
    });
    const nav = await l.app.evaluate(() => (globalThis as unknown as { __nav: string[] }).__nav);
    console.log("frames nav:\n" + nav.join("\n"));
    console.log("frames run log:\n" + c.lines.filter((x) => x.ev === "log" && x.run === run).map((x) => x.text).join("\n") + "\nframes:\n" + frames.join("\n"));
    throw e;
  });
  expect(d, JSON.stringify(d)).toMatchObject({ ok: true });
  const v = d.value as { names: string[]; after: string[]; far: { x: number; y: number; off?: boolean } };
  expect(v.names).toEqual(["e1 text Shadow field", "e2 button Inner button", "f1.e1 text Card email", "f1.e2 button Far button", "f2.e1 text Near field"]);
  expect(v.after).toEqual(["Shadow field = s1", "Inner pressed", "Card email = ops@example.com", "Far pressed", "Near field = n1"]);
  // Placed where the frame is: below the fold (the tab is 600 px tall),
  // inside the second frame's border and padding.
  expect(v.far).toMatchObject({ off: true });
  expect(v.far.x).toBeGreaterThan(8);
  expect(v.far.y).toBeGreaterThan(600);
});

test("a tab a run's tab opens is the run's: a link to a new tab, and window.open", async () => {
  await open();
  const c = await knock();
  const run = await start(
    c,
    `const tab = await browser.open(${JSON.stringify(origins.api + "/agent-popup")});
     const until = async (n) => { for (let i = 0; i < 40; i++) { const t = await browser.tabs(); if (t.length >= n) return t; await sleep(250); } return browser.tabs(); };
     await tab.click("New tab link");
     const two = await until(2);
     await tab.click("Open by script");
     const three = await until(3);
     const titles = [];
     for (const t of three.slice(1)) { await t.wait("Play with me", { timeout: 300 }).catch(() => {}); titles.push((await t.read()).text.slice(0, 40)); }
     return { two: two.length, three: three.length, ids: three.map((t) => t.id), titles };`,
  );
  const d = await done(c, run);
  expect(d, JSON.stringify(d)).toMatchObject({ ok: true });
  const v = d.value as { two: number; three: number; ids: number[]; titles: string[] };
  expect(v).toMatchObject({ two: 2, three: 3 });
  expect(v.titles).toEqual([expect.stringContaining("Play with me"), expect.stringContaining("Opened by script")]);
  // The page opened each as the run's, with the agent's face: never the person's.
  const asks = (await heard()).filter((e) => e.kind === "open");
  expect(asks.map((e) => String(e.url).replace(origins.api, ""))).toEqual(["/agent-popup", "/agent-site", "/agent-form-done"]);
  expect(asks.every((e) => e.run === run && e.agent === AGENT)).toBe(true);
  expect(c.lines.filter((x) => x.ev === "log").map((x) => String(x.text).replace(/\d+/g, "N"))).toEqual(
    expect.arrayContaining([expect.stringContaining("opened tab N: " + origins.api.replace(/\d+/g, "N") + "/agent-site")]),
  );
});

test("a program may press two links that open tabs one right after the other: it gets both", async () => {
  await open();
  const c = await knock();
  const run = await start(
    c,
    `const tab = await browser.open(${JSON.stringify(origins.api + "/agent-popup")});
     await tab.click("New tab link");
     await tab.click("Open by script");
     for (let i = 0; i < 40 && (await browser.tabs()).length < 3; i++) await sleep(100);
     return (await browser.tabs()).length;`,
  );
  expect(await done(c, run)).toMatchObject({ ok: true, value: 3 });
});

test("a page that opens tabs without end fills the run's eight and no more, and the program hears why", async () => {
  await open();
  const c = await knock();
  const run = await start(
    c,
    `const tab = await browser.open(${JSON.stringify(origins.api + "/agent-popup")});
     await tab.click("Open twelve");
     for (let i = 0; i < 80 && (await browser.tabs()).length < 8; i++) await sleep(100);
     await sleep(500);
     return (await browser.tabs()).length;`,
  );
  expect(await done(c, run)).toMatchObject({ ok: true, value: 8 });
  const said = c.lines.filter((x) => x.ev === "log" && x.run === run).map((x) => String(x.text)).filter((x) => x.includes("didn't get it"));
  expect(said).toEqual([expect.stringMatching(/\/agent-form-done\?7, and the run didn't get it: the run has its 8 tabs already$/)]);
  // The person's limit still holds for what isn't the run's: one of the rest.
  expect(l.external().filter((x) => x.includes("/agent-form-done"))).toHaveLength(1);
});

test("a tab the page doesn't draw is still pressed and typed in; its picture, if none, says why", async () => {
  await open();
  // How the Desk hides the tabs not shown: not drawn at all.
  await l.page.evaluate(() => Object.assign((window as unknown as { __runs: PageRuns }).__runs, { hide: "visibility:hidden" }));
  const c = await knock();
  const run = await start(
    c,
    `const tab = await browser.open(${JSON.stringify(origins.api + "/agent-site")});
     await tab.click("Press me");
     await tab.fill("Your name", "hidden");
     try { await tab.shot(); return "shot"; } catch (e) { return e.code + ": " + e.message; }`,
  );
  const d = await done(c, run, 20_000);
  // Linux draws nothing there (UnknownVizError); whatever an OS does, a
  // picture either comes or says why, and never hangs the run.
  expect(d).toMatchObject({ ok: true, value: expect.stringMatching(/^(shot|failed: the tab isn't drawn)/) });
  if (process.platform === "linux") expect(d.value).toMatch(/^failed: the tab isn't drawn/);
  expect(await inTab("window.__pressed")).toBe(1);
  expect(await inTab("document.getElementById('name').value")).toBe("hidden");
});

test("the program has no Node, no network and no windows: only its tabs", async () => {
  await open();
  const c = await knock();
  const run = await start(
    c,
    `let reached = "refused";
     try { await fetch(${JSON.stringify(origins.api + "/third")}); reached = "reached"; } catch {}
     let socket = "refused";
     try { await new Promise((ok, no) => { const w = new WebSocket("ws://127.0.0.1:9/"); w.onopen = ok; w.onerror = no; }); socket = "reached"; } catch {}
     return { require: typeof require, process: typeof process, module: typeof module, reached, socket, popup: window.open(${JSON.stringify(origins.api + "/third")}) === null, origin: location.origin };`,
  );
  const d = await done(c, run);
  expect(d).toMatchObject({ ok: true, value: { require: "undefined", process: "undefined", module: "undefined", reached: "refused", socket: "refused", popup: true, origin: "null" } });
  expect(l.external()).toEqual([]);
});

test("Stop ends a program that never stops, at once; so does its client going", async () => {
  await open();
  const c = await knock();
  const run = await start(c, `await browser.open(${JSON.stringify(origins.api + "/agent-site")}); while (true) {}`);
  await expect.poll(async () => (await heard()).some((e) => e.kind === "state" && e.run === run && (e.tabs as number[]).length === 1)).toBe(true);
  const runners = () => l.app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((w) => w.getURL().startsWith("data:text/html") && w.getURL().includes("mafold%20run")).length);
  expect(await runners()).toBe(1);
  const t0 = Date.now();
  await l.page.evaluate((r) => (window as unknown as { mafoldHost: { browserRuns: { stop(r: string): void } } }).mafoldHost.browserRuns.stop(r), run);
  expect(await done(c, run, 5_000)).toMatchObject({ ok: false, error: "stopped" });
  expect(Date.now() - t0).toBeLessThan(3_000);
  await expect.poll(runners).toBe(0);
  await expect.poll(async () => (await heard()).filter((e) => e.kind === "state" && e.run === run).at(-1)?.state).toBe("stopped");

  const second = await start(c, "await sleep(60000)");
  await expect.poll(async () => (await heard()).some((e) => e.kind === "state" && e.run === second)).toBe(true);
  c.s.destroy();
  await expect.poll(async () => (await heard()).filter((e) => e.kind === "state" && e.run === second).at(-1)?.state).toBe("stopped");
  await expect.poll(runners).toBe(0);
});

test("asked for a step, it waits until the person hands the tabs back; taken over, it waits too", async () => {
  await open();
  const c = await knock();
  const site = `${origins.api}/agent-site`;
  const run = await start(c, `const tab = await browser.open(${JSON.stringify(site)}); await browser.ask("Approve the passkey"); return (await tab.read()).title;`);
  await expect.poll(() => c.lines.find((x) => x.ev === "state" && x.state === "needs-you")).toMatchObject({ run, why: "Approve the passkey" });
  await expect.poll(async () => (await heard()).filter((e) => e.kind === "state").at(-1)).toMatchObject({ run, state: "needs-you", why: "Approve the passkey" });
  await new Promise((r) => setTimeout(r, 500));
  expect(doneOf(c, run)).toBeUndefined();
  const control = (r: string, to: string) => l.page.evaluate(([r2, t]) => (window as unknown as { mafoldHost: { browserRuns: { control(r: string, to: string): void } } }).mafoldHost.browserRuns.control(r2, t), [r, to] as const);
  await control(run, "agent");
  expect(await done(c, run)).toMatchObject({ ok: true, value: "fixture" });

  // Taken over while it works: what it does in its tabs waits, until handed back.
  const second = await start(
    c,
    `const tab = await browser.open(${JSON.stringify(site)});
     console.log("opened");
     let n = 0;
     while (n < 30) { await tab.look(); n += 1; console.log("n" + n); await sleep(50); }
     return n;`,
  );
  const logs = () => c.lines.filter((x) => x.ev === "log" && x.run === second).length;
  await expect.poll(logs).toBeGreaterThan(2);
  await control(second, "you");
  await expect.poll(() => c.lines.some((x) => x.ev === "state" && x.run === second && x.state === "yours")).toBe(true);
  const held = logs();
  await new Promise((r) => setTimeout(r, 1000));
  // One look already on its way may land.
  expect(logs()).toBeLessThanOrEqual(held + 1);
  expect(doneOf(c, second)).toBeUndefined();
  await control(second, "agent");
  expect(await done(c, second)).toMatchObject({ ok: true, value: 30 });
});

test("the person's no: nothing runs, and the page never hears of it", async () => {
  await open("no");
  const c = await knock();
  const denied = await start(c, "return 1");
  expect(await done(c, denied)).toMatchObject({ ok: false, error: "denied" });
  expect((await heard()).filter((e) => e.run === denied)).toEqual([]);
});

test("a tab the person already had, a syntax error, a run past its time and a profile that isn't there get nothing", async () => {
  await open();
  // A tab of the person's: handed over in place of the one asked for.
  const old = await l.page.evaluate(
    (src) =>
      new Promise<number>((resolve) => {
        const v = document.createElement("webview") as HTMLElement & { getWebContentsId(): number };
        v.setAttribute("partition", "persist:mafold-sites");
        v.setAttribute("src", src);
        v.style.cssText = "position:fixed;left:0;top:0;width:400px;height:300px;display:flex";
        v.addEventListener("dom-ready", () => resolve(v.getWebContentsId()), { once: true });
        document.body.append(v);
      }),
    `${origins.api}/agent-site`,
  );
  await l.page.evaluate((id) => Object.assign((window as unknown as { __runs: PageRuns }).__runs, { answer: "old", old: id }), old);
  const c2 = await knock();
  const swapped = await start(c2, `try { await browser.open(${JSON.stringify(origins.api + "/agent-site")}); return "opened"; } catch (e) { return e.code; }`);
  expect(await done(c2, swapped)).toMatchObject({ ok: true, value: "tab" });

  const wrong = await start(c2, "const = 1;");
  const w = await done(c2, wrong);
  expect(w).toMatchObject({ ok: false, error: "program" });
  expect(String(w.message)).toMatch(/^SyntaxError: .*\(line 1\)$/);

  const slow = await start(c2, "await sleep(20000)", { timeout_ms: 1500 });
  expect(await done(c2, slow, 10_000)).toMatchObject({ ok: false, error: "timeout" });

  c2.send({ op: "run", id: "nowhere", program: "return 1", profile: "p-00000000" });
  await expect.poll(() => c2.lines.find((x) => x.ev === "error" && x.id === "nowhere")).toMatchObject({ error: "profile" });
});

/** The cli an agent runs (`mafold browser run`, mafold-cli src/browser.rs),
 *  when one is built: its path in MAFOLD_E2E_CLI. CI builds none, so there
 *  this is skipped; the door's half of the wire is the tests above, the cli's
 *  is its own unit tests. */
const CLI = process.env.MAFOLD_E2E_CLI ?? "";

test("the cli hands a program over through the door: its log, its picture and its value come back", async () => {
  test.skip(!CLI || !existsSync(CLI), "no cli built (MAFOLD_E2E_CLI)");
  await open();
  await expect.poll(() => readKey()).not.toBeNull();
  // The cli finds the key in ~/.mafold, and asks the server who it is.
  const home = mkdtempSync(join(tmpdir(), "mafold-cli-home-"));
  symlinkSync(l.dirs.mafoldHome, join(home, ".mafold"));
  const api = createHttpServer((req, res) => {
    if (req.url === "/api/getMe") res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, result: { username: AGENT, display_name: "Claude", kind: "bot" } }));
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(api.address() as { port: number }).port}`;
  const out = join(home, "shots");
  const program = `const tab = await browser.open(${JSON.stringify(origins.api + "/agent-site")});
    console.log("opened", (await tab.look()).title);
    await tab.click("Press me");
    await tab.shot("after");
    return { pressed: true };`;
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: home, MAFOLD_BASE: base, MAFOLD_BOT_TOKEN: "mb_e2e" };
  const cli = (...args: string[]) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const p = spawn(CLI, args, { env });
      let stdout = "";
      let stderr = "";
      p.stdout.on("data", (d) => (stdout += d));
      p.stderr.on("data", (d) => (stderr += d));
      p.on("close", (code) => resolve({ code, stdout, stderr }));
    });
  const said = await cli("browser", "run", "-c", program, "--out", out, "--json");
  // As text: the log as it comes, the value last on a line of its own.
  const text = await cli("browser", "run", "-c", `console.log("hi"); return { n: 2 };`);
  // Half an emoji, in the log and in the value: the run still ends (12-23).
  const half = await cli("browser", "run", "-c", `console.log("log " + "😀".slice(0, 1)); return "ok " + "😀".slice(0, 1);`);
  const thrown = await cli("browser", "run", "-c", `throw new Error("nope")`);
  // A file named with --file is one the program may upload.
  writeFileSync(join(home, "a.txt"), "one");
  // The frames after our session is on the tab, as in the frames' test above.
  const upload = `const tab = await browser.open(${JSON.stringify(origins.api + "/third")});
    await tab.goto(${JSON.stringify(origins.api + "/agent-upload")});
    await tab.upload("Your photo", "a.txt");
    await tab.close();
    return "up";`;
  const uploaded = await cli("browser", "run", "-c", upload, "--file", join(home, "a.txt"));
  const absent = await cli("browser", "run", "-c", upload, "--file", join(home, "no.txt"));
  api.close();
  expect(uploaded.stdout, uploaded.stderr).toBe('result: "up"\n');
  expect(absent.code).toBe(1);
  expect(absent.stderr).toContain("no.txt");
  expect(text.code, text.stderr).toBe(0);
  expect(text.stdout).toBe('hi\nresult: {"n":2}\n');
  expect(half.stdout, half.stderr).toBe('log \ufffd\nresult: "ok \ufffd"\n');
  expect(thrown.code).toBe(1);
  expect(thrown.stderr).toContain("the program threw: Error: nope");
  expect(said.code, said.stderr).toBe(0);
  const r = JSON.parse(said.stdout) as { ok: boolean; value: unknown; log: string[]; shots: Array<{ name: string; path: string }> };
  expect(r).toMatchObject({ ok: true, value: { pressed: true }, log: ["opened fixture"] });
  expect(r.shots).toEqual([{ name: "after", path: join(out, "after.jpg") }]);
  // A real JPEG, from the tab the page opened.
  expect(readFileSync(join(out, "after.jpg")).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  expect(await inTab("window.__pressed")).toBe(1);
});
