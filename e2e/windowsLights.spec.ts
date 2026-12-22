// Windows: no title bar of the system's, the three lights instead (ops 12-21).
// The page draws them in the wide layout; until it does — a slow load, the
// offline page — and in the phone layout, the shell draws them itself
// (src/main/shellLights.ts, frame.ts). Pressed here with the system's own
// mouse: whether a point is a button or a piece of title bar is decided by
// Windows asking the window (WM_NCHITTEST), which a synthetic click skips.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication } from "@playwright/test";

import { TITLE_BAR, TRAFFIC_PILL } from "../src/main/chrome";
import { launch, start, startOrigins, type Launched, type Origins } from "./fixtures";
import { captureWindow, geometry, mouse, place, type Geometry, type MouseCmd } from "./os/real";

type Frame = { bar: boolean; page: { x: number; y: number; width: number; height: number }; min: number[]; shellLights: boolean };
type Hook = { frame(): Frame; openChatWindow(conv: string): void };
const frame = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { __mafoldTest: Hook }).__mafoldTest.frame());
type Host = { setWindowLayout(l: string): void; setWindowControls(d: boolean): void; windowControl(a: string): void };
const host = (l: Launched, fn: keyof Host, arg: string | boolean) =>
  l.page.evaluate(([f, a]) => ((window as unknown as { mafoldHost: Record<string, (v: unknown) => void> }).mafoldHost[f as string])(a), [fn, arg] as const);

/** The three dots' centres in the window: in the page's pill slot, or in the shell's bar. */
const slotAt = (i: number) => ({ x: TRAFFIC_PILL.left + 5 + 6 + i * 18, y: TRAFFIC_PILL.top + TRAFFIC_PILL.height / 2 });
const barAt = (i: number) => ({ x: 12 + 6 + i * 18, y: TITLE_BAR.height / 2 });
const [CLOSE, MINIMIZE, ZOOM] = [0, 1, 2];

const real = async (cmd: MouseCmd, g: Geometry) => {
  const o = await mouse(cmd, g.scale);
  expect(o, "the runner posts real mouse input").toEqual({ ok: true });
};
const press = async (app: ElectronApplication, at: { x: number; y: number }) => {
  const g = await geometry(app);
  await real(["click", g.bounds.x + at.x, g.bounds.y + at.y], g);
};
const maximized = async (app: ElectronApplication) => (await geometry(app)).maximized;
const visible = (app: ElectronApplication) => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].isVisible());

test.skip(process.platform !== "win32", "Windows' own window chrome");

let origins: Origins;
let l: Launched | null = null;
let out = "";
test.beforeAll(async () => {
  origins = await startOrigins();
  out = join(test.info().project.outputDir, "windows-lights");
  mkdirSync(out, { recursive: true });
});
test.afterAll(() => origins.close());
test.afterEach(async () => {
  await l?.app.close();
  l = null;
});

/** Every point of the page drags the window, as the loading picture's do. */
const dragsAllOver = () => l!.page.addStyleTag({ content: "body{min-height:100vh;-webkit-app-region:drag}" });

test("a page that draws none: the shell's lights work under a real mouse, on a page that drags all over", async () => {
  l = await launch(origins.web, origins.api);
  await l.page.waitForSelector("#h");
  const { app } = l;
  await dragsAllOver();
  let g = await place(app, 900, 600, 80);
  // No title bar: the page starts at the window's top.
  expect(g.page.y - g.bounds.y).toBe(0);
  expect((await frame(app)).shellLights).toBe(true);
  await captureWindow(app, join(out, "slot.png"));

  await press(app, slotAt(ZOOM));
  await expect.poll(() => maximized(app)).toBe(true);
  // A maximized window hangs over the screen's edges by its border: from the content.
  g = await geometry(app);
  await real(["click", g.content.x + slotAt(ZOOM).x, g.content.y + slotAt(ZOOM).y], g);
  await expect.poll(() => maximized(app)).toBe(false);

  // Beside the lights the window moves…
  g = await place(app, 900, 600, 80);
  await real(["drag", g.bounds.x + 400, g.bounds.y + 30, g.bounds.x + 480, g.bounds.y + 80, 600, 20], g);
  await expect.poll(async () => (await geometry(app)).bounds.x - g.bounds.x).toBeGreaterThan(60);
  // …a double-click there maximizes it, as on a title bar…
  g = await place(app, 900, 600, 80);
  await real(["dclick", g.bounds.x + 400, g.bounds.y + 30], g);
  await expect.poll(() => maximized(app)).toBe(true);
  // …and its corner still resizes it: from the 8 px just outside what shows,
  // where Windows keeps every window's resize border.
  g = await place(app, 900, 600, 80);
  const [right, bottom] = [g.bounds.x + g.bounds.width, g.bounds.y + g.bounds.height];
  await real(["drag", right + 3, bottom + 3, right + 63, bottom + 43, 600, 20], g);
  await expect.poll(async () => (await geometry(app)).bounds.width - g.bounds.width).toBeGreaterThan(40);

  await press(app, slotAt(MINIMIZE));
  await expect.poll(async () => (await geometry(app)).minimized).toBe(true);
  await place(app, 900, 600, 80);
  // Close puts the window away; Mafold keeps running.
  await press(app, slotAt(CLOSE));
  await expect.poll(() => visible(app)).toBe(false);
});

test("the page draws them: the shell's go, its press works the window, and a new document brings the shell's back", async () => {
  l = await launch(origins.web, origins.api);
  await l.page.waitForSelector("#h");
  const { app } = l;
  await host(l, "setWindowLayout", "wide");
  await host(l, "setWindowControls", true);
  await expect.poll(async () => (await frame(app)).shellLights).toBe(false);
  await host(l, "windowControl", "zoom");
  await expect.poll(() => maximized(app)).toBe(true);
  await host(l, "windowControl", "zoom");
  await expect.poll(() => maximized(app)).toBe(false);
  await l.page.reload();
  await l.page.waitForSelector("#h");
  await expect.poll(async () => (await frame(app)).shellLights).toBe(true);
});

test("phone layout: the shell's bar above the page, with the lights in it, also in full screen", async () => {
  l = await launch(origins.web, origins.api);
  await l.page.waitForSelector("#h");
  const { app } = l;
  await place(app, 420, 640, 80);
  await host(l, "setWindowLayout", "phone");
  await expect.poll(async () => (await frame(app)).bar).toBe(true);
  const f = await frame(app);
  expect(f.page.y).toBe(TITLE_BAR.height);
  expect(f.shellLights).toBe(false);
  await captureWindow(app, join(out, "bar.png"));
  await press(app, barAt(ZOOM));
  await expect.poll(() => maximized(app)).toBe(true);
  await place(app, 420, 640, 80);
  await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].setFullScreen(true));
  await expect.poll(async () => (await geometry(app)).bounds.width).toBeGreaterThan(420);
  expect((await frame(app)).bar).toBe(true);
  await press(app, barAt(ZOOM));
  await expect.poll(() => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].isFullScreen())).toBe(false);
});

test("the site can't be reached: the offline page has the shell's lights", async () => {
  const s = await start("http://127.0.0.1:9", origins.api);
  try {
    await expect.poll(() => s.app.windows().some((p) => p.url().includes("offline.html")), { timeout: 30_000 }).toBe(true);
    await place(s.app, 900, 600, 80);
    await expect.poll(async () => (await frame(s.app)).shellLights).toBe(true);
    await captureWindow(s.app, join(out, "offline.png"));
    await press(s.app, slotAt(ZOOM));
    await expect.poll(() => maximized(s.app)).toBe(true);
  } finally {
    await s.app.close();
  }
});
