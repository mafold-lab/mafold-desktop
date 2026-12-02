// "Open Telegram?" (cap `open-app`, openApp.ts), in the real shell: a site on
// a tab pressing a link to another program asks the page whose tab it is —
// the main page for its own, and for the Desk it draws — and opens it only on
// the page's yes, from the shell; "Always allow" is kept for that site and
// scheme. A page the person opened counts as pressed as it lands (t.me
// sends itself to `tg:`). Nothing asks without a press, for a program the
// system lacks, or with nobody listening. Linux names no program for any
// scheme, so the system's answer is played here (`app.getApplicationNameForProtocol`).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

import { launch, startOrigins, type Launched, type Origins } from "./fixtures";

const SITE_PARTITION = "persist:mafold-sites";

let origins: Origins;
let l: Launched;

test.beforeAll(async () => {
  origins = await startOrigins();
});
test.afterAll(async () => {
  await origins.close();
});
test.beforeEach(async () => {
  l = await launch(origins.web, origins.api);
  await l.page.waitForSelector("#h");
  // The system has Telegram for `tg:` and nothing else.
  await l.app.evaluate(({ app }) => {
    app.getApplicationNameForProtocol = (url: string) => (url.toLowerCase().startsWith("tg:") ? "Telegram" : "");
  });
});
test.afterEach(async () => {
  await l.app.close();
});

interface Ask {
  id: string;
  app: string;
  origin: string;
  desk?: true;
}
declare const window: Window & { __asks: Ask[]; __desk: Window | null };
declare const mafoldHost: {
  caps: string[];
  on(name: string, cb: (payload: never) => void): () => void;
  answerOpenApp?(id: string, open: boolean, always: boolean): void;
  deskControl?(action: string): void;
};

/** The page listening, as OpenAppAsk.tsx does. */
const listen = () =>
  l.page.evaluate(() => {
    window.__asks = [];
    (window as unknown as { __off(): void }).__off = mafoldHost.on("open-app", ((a: Ask) => window.__asks.push(a)) as never);
  });
const asks = () => l.page.evaluate(() => window.__asks);
const answer = (id: string, open: boolean, always: boolean) => l.page.evaluate((a) => mafoldHost.answerOpenApp?.(a.id, a.open, a.always), { id, open, always });

const guests = () => l.app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((w) => w.getType() === "webview").map((w) => ({ id: w.id, url: w.getURL() })));

/** The site on a tab, in `doc` (the page's own, or the drawn Desk's). */
async function site(inDesk = false, path = "/site"): Promise<number> {
  await l.page.evaluate(
    ([src, partition, inDesk]) => {
      const d = inDesk ? window.__desk!.document : document;
      const w = d.createElement("webview");
      w.setAttribute("src", src as string);
      w.setAttribute("partition", partition as string);
      w.style.cssText = "position:fixed;left:0;top:0;width:640px;height:480px;display:flex";
      d.body.append(w);
    },
    [`${origins.api}${path}`, SITE_PARTITION, inDesk] as const,
  );
  await expect.poll(async () => (await guests()).find((g) => g.url.endsWith(path))?.url).toBeTruthy();
  const { id } = (await guests()).find((g) => g.url.endsWith(path))!;
  await expect.poll(() => run(id, "document.readyState")).toBe("complete");
  return id;
}

const run = <T = unknown>(id: number, js: string): Promise<T> =>
  l.app.evaluate(({ webContents }, a) => webContents.fromId(a.id)!.mainFrame.executeJavaScript(a.js), { id, js }) as Promise<T>;

/** A real press on the site, by the person's own input path (sites.spec.ts). */
async function press(id: number, el: string): Promise<void> {
  const at = await run<{ x: number; y: number }>(id, `(() => { const r = document.querySelector(${JSON.stringify(el)}).getBoundingClientRect(); return { x: r.left + 20, y: r.top + 20 }; })()`);
  await l.app.evaluate(
    ({ webContents }, a) => {
      const w = webContents.fromId(a.id)!;
      w.focus();
      const ev = { x: a.at.x, y: a.at.y, button: "left" as const, clickCount: 1 };
      const send = Object.getPrototypeOf(w).sendInputEvent.bind(w) as Electron.WebContents["sendInputEvent"];
      send({ type: "mouseMove", x: a.at.x, y: a.at.y });
      send({ ...ev, type: "mouseDown" });
      send({ ...ev, type: "mouseUp" });
    },
    { id, at },
  );
}

const opened = () => l.external().filter((x) => x.includes("tg:"));

test("the shell offers it", async () => {
  expect(await l.page.evaluate(() => mafoldHost.caps.includes("open-app"))).toBe(true);
  expect(await l.page.evaluate(() => typeof mafoldHost.answerOpenApp)).toBe("function");
});

test("a press on a tg: link asks the page, and Open opens it from the shell", async () => {
  await listen();
  const id = await site();
  await press(id, "#tg");
  await expect.poll(asks).toHaveLength(1);
  const [a] = await asks();
  expect(a).toMatchObject({ app: "Telegram", origin: origins.api });
  expect(a.desk).toBeUndefined();
  // Asked, not opened; the site stays where it was.
  expect(opened()).toEqual([]);
  expect(await run(id, "location.pathname")).toBe("/site");
  await answer(a.id, true, false);
  await expect.poll(opened).toEqual(["open-app\ttg://resolve?domain=mafold"]);
  // An answer counts once.
  await answer(a.id, true, false);
  await l.page.waitForTimeout(1200);
  expect(opened()).toHaveLength(1);
});

test("a popup to a program asks the same way", async () => {
  await listen();
  const id = await site();
  await press(id, "#tgPopup");
  await expect.poll(asks).toHaveLength(1);
  expect((await asks())[0]).toMatchObject({ app: "Telegram", origin: origins.api });
  expect(opened()).toEqual([]);
});

test("Cancel opens nothing, and the next press asks again", async () => {
  await listen();
  const id = await site();
  await press(id, "#tg");
  await expect.poll(asks).toHaveLength(1);
  // One question per tab until it is answered.
  await press(id, "#tg");
  await l.page.waitForTimeout(400);
  expect(await asks()).toHaveLength(1);
  await answer((await asks())[0].id, false, true);
  await l.page.waitForTimeout(400);
  expect(opened()).toEqual([]);
  await press(id, "#tg");
  await expect.poll(asks).toHaveLength(2);
});

test("Always allow: this site's next tg: link opens without asking, and it is kept with the site's answers", async () => {
  await listen();
  const id = await site();
  await press(id, "#tg");
  await expect.poll(asks).toHaveLength(1);
  await answer((await asks())[0].id, true, true);
  await expect.poll(opened).toHaveLength(1);
  // Past the once-a-second limit.
  await l.page.waitForTimeout(1100);
  await press(id, "#tg");
  await expect.poll(opened).toHaveLength(2);
  expect(await asks()).toHaveLength(1);
  const saved = JSON.parse(readFileSync(join(l.dirs.userData, "site-permissions.json"), "utf8")) as Record<string, Record<string, boolean>>;
  expect(saved[origins.api]).toEqual({ "app:tg": true });
  // Settings ▸ forget what sites stored: asked again.
  expect(await l.page.evaluate(() => (mafoldHost as unknown as { clearSiteData(): Promise<boolean> }).clearSiteData())).toBe(true);
  await l.page.waitForTimeout(1100);
  await press(id, "#tg");
  await expect.poll(asks).toHaveLength(2);
  expect(opened()).toHaveLength(2);
});

test("a page the person opened that goes to Telegram as it lands asks (t.me/durov)", async () => {
  await listen();
  await site(false, "/tme");
  await expect.poll(asks).toHaveLength(1);
  expect((await asks())[0]).toMatchObject({ app: "Telegram", origin: origins.api });
  expect(opened()).toEqual([]);
});

test("nothing asks without a press, for a program the system lacks, or with nobody listening", async () => {
  await listen();
  const id = await site();
  // No press: a site can't launch a program by itself — once the load the
  // person started is past (it counts as a press for 5 s).
  await l.page.waitForTimeout(5100);
  await run(id, `location.href = "tg://resolve?domain=self"`);
  await l.page.waitForTimeout(400);
  // No program for it.
  await press(id, "#zoom");
  await l.page.waitForTimeout(400);
  expect(await asks()).toEqual([]);
  // Nobody listening (an older page): refused, as before.
  await l.page.evaluate(() => (window as unknown as { __off(): void }).__off());
  await press(id, "#tg");
  await l.page.waitForTimeout(600);
  expect(await asks()).toEqual([]);
  expect(l.external()).toEqual([]);
  expect(await run(id, "location.pathname")).toBe("/site");
});

test("on the Desk the main page draws, the main page is asked, for the Desk", async () => {
  await listen();
  await l.page.evaluate(() => {
    window.__desk = window.open("about:blank", "mafold-desk");
    mafoldHost.deskControl?.("show");
  });
  const id = await site(true);
  await press(id, "#tg");
  await expect.poll(asks).toHaveLength(1);
  const [a] = await asks();
  expect(a).toMatchObject({ app: "Telegram", origin: origins.api, desk: true });
  await answer(a.id, true, false);
  await expect.poll(opened).toEqual(["open-app\ttg://resolve?domain=mafold"]);
});
