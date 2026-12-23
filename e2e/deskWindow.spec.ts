// The Desk in a window of its own (deskWindow.ts), in the real shell: what the
// main page hands it comes up as one window that knows it is the Desk, hears
// each thing once it listens, refuses what isn't a link or a file, closes from
// its own page, and comes back where it was left. The fixture page plays the
// web app in both windows.

import { expect, test, type Page } from "@playwright/test";

import { launch, startOrigins, type Launched, type Origins } from "./fixtures";
import { DESK_WINDOW_CAPS } from "../src/shared/desktopHost.generated";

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
});
test.afterEach(async () => {
  await l.app.close();
});

declare const mafoldHost: {
  caps: string[];
  desk?: true;
  openDesk?(open: unknown): void;
  closeDesk?(): void;
  on(name: string, cb: (payload: never) => void): () => void;
};
declare const window: Window & { __got: unknown[] };

type Hooks = { deskOpen(): boolean; deskSubscribed(name: string): boolean };
const deskOpen = () => l.app.evaluate(() => (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskOpen());
const deskHears = () => l.app.evaluate(() => (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskSubscribed("desk-open"));

const LINK = { kind: "site", url: "https://example.com/" };
const PDF = { kind: "file", file: { kind: "file", id: "file:pdf", tag: "", props: {}, page: { name: "deck.pdf", kind: "pdf" } } };

/** Every window but the main one — and not the main window's loading cover
 *  (cover.ts), a page of its own until it lifts: taken for the Desk, it closed
 *  under the test (macOS CI, 12-02 "Target page… has been closed"). */
const others = () => l.app.windows().filter((p) => p !== l.page && !p.url().startsWith("data:"));

async function deskPage(): Promise<Page> {
  await expect.poll(() => others().length).toBe(1);
  const page = others()[0];
  await page.waitForSelector("#h");
  return page;
}

/** The Desk's page starts listening, as DeskApp does, and keeps what it hears. */
const listen = (p: Page) =>
  p.evaluate(() => {
    window.__got = [];
    mafoldHost.on("desk-open", (o) => window.__got.push(o));
  });

const handOver = (open: unknown) => l.page.evaluate((o) => mafoldHost.openDesk?.(o), open);

test("the main page hands the Desk a link: its window comes up, knows it is the Desk, and hears it", async () => {
  expect(await l.page.evaluate(() => mafoldHost.caps.includes("desk-window"))).toBe(true);
  expect(await l.page.evaluate(() => mafoldHost.desk)).toBeUndefined();
  await handOver(LINK);
  await expect.poll(deskOpen).toBe(true);
  const desk = await deskPage();
  expect(await desk.evaluate(() => mafoldHost.desk)).toBe(true);
  // Only the Desk's caps, of those this computer offers at all. Its page draws
  // its lights on Windows too; the main window's draws three buttons there.
  const offered = await l.page.evaluate(() => mafoldHost.caps);
  if (process.platform === "win32") offered.push("window-controls");
  expect(await desk.evaluate(() => [...mafoldHost.caps].sort())).toEqual(DESK_WINDOW_CAPS.filter((c) => offered.includes(c)).sort());
  // The link waited for the page to listen; it comes once, as sent.
  await listen(desk);
  await expect.poll(deskHears).toBe(true);
  await expect.poll(() => desk.evaluate(() => window.__got)).toEqual([LINK]);
});

test("what comes next goes to the same window, in order", async () => {
  await handOver(LINK);
  const desk = await deskPage();
  await listen(desk);
  await expect.poll(() => desk.evaluate(() => window.__got.length)).toBe(1);
  await handOver(PDF);
  await desk.evaluate(() => mafoldHost.openDesk?.({ kind: "site", url: "https://example.org/" }));
  await expect.poll(() => desk.evaluate(() => window.__got)).toEqual([LINK, PDF, { kind: "site", url: "https://example.org/" }]);
  expect(others()).toHaveLength(1);
});

test("nothing but a link or a file opens it", async () => {
  for (const bad of [{ kind: "app", url: "https://example.com/" }, { kind: "site", url: 42 }, { kind: "file", file: [1] }, { kind: "file" }]) await handOver(bad);
  await l.page.evaluate(() => (mafoldHost.openDesk as unknown as (o: string) => void)("not json"));
  await l.page.waitForTimeout(500);
  expect(await deskOpen()).toBe(false);
  expect(others()).toHaveLength(0);
});

test("its own page closes it, and it comes back where it was left", async () => {
  await handOver(LINK);
  const desk = await deskPage();
  const moved = { x: 140, y: 120, width: 900, height: 640 };
  await l.app.evaluate(({ BrowserWindow }, b) => {
    const t = globalThis as unknown as { __mafoldTest: { deskPage(): Electron.WebContents | null } };
    BrowserWindow.fromWebContents(t.__mafoldTest.deskPage()!)!.setBounds(b);
  }, moved);
  await desk.waitForTimeout(700); // the move is kept after 500 ms
  await desk.evaluate(() => mafoldHost.closeDesk?.()).catch(() => {});
  await expect.poll(deskOpen).toBe(false);
  await expect.poll(() => others().length).toBe(0);

  await handOver(LINK);
  await deskPage();
  const back = await l.app.evaluate(({ BrowserWindow }) => {
    const t = globalThis as unknown as { __mafoldTest: { deskPage(): Electron.WebContents | null } };
    const page = t.__mafoldTest.deskPage();
    return page ? (BrowserWindow.fromWebContents(page)?.getBounds() ?? null) : null;
  });
  expect(back).not.toBeNull();
  expect(back!.width).toBe(moved.width);
  expect(back!.height).toBe(moved.height);
});

test("the main page closes it too (signing out)", async () => {
  await handOver(LINK);
  await deskPage();
  await l.page.evaluate(() => mafoldHost.closeDesk?.());
  await expect.poll(deskOpen).toBe(false);
});
