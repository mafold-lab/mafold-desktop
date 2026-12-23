// Windows' three buttons in the main window's top strip (ops 12-23): the page
// draws them, the shell while no page does (src/main/windowsBar.ts), in the
// same places. Pressed with the system's own mouse: whether a point is a button,
// a piece of title bar or the window's edge is decided by Windows asking the
// window (WM_NCHITTEST), which a synthetic click skips.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { WINDOWS_BAR } from "../src/main/windowsBarPlan";
import { launch, start, startOrigins, type Launched, type Origins } from "./fixtures";
import { captureWindow, geometry, mouse, place, type Geometry, type MouseCmd } from "./os/real";

test.skip(process.platform !== "win32", "Windows' own three buttons");

type Hook = { frame(): { page: { x: number; y: number; width: number; height: number } } };
const pageAt = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { __mafoldTest: Hook }).__mafoldTest.frame().page);

type Button = "minimize" | "zoom" | "close";
/** The middle of a button, how far in from the window's right side. */
const fromRight = (b: Button, flat: boolean) => (flat ? 0 : WINDOWS_BAR.right) + WINDOWS_BAR.button * { close: 0.5, zoom: 1.5, minimize: 2.5 }[b];

const real = async (cmd: MouseCmd, g: Geometry) => {
  expect(await mouse(cmd, g.scale), "the runner posts real mouse input").toEqual({ ok: true });
};
/** `y`: down from the window's top — the strip's whole height is the button's. */
const press = async (app: ElectronApplication, b: Button, flat = false, y = 6) => {
  const g = await geometry(app);
  await real(["click", g.content.x + g.content.width - fromRight(b, flat), g.content.y + y], g);
};
const maximized = async (app: ElectronApplication) => (await geometry(app)).maximized;
const visible = (app: ElectronApplication) => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].isVisible());
const shellsUp = (app: ElectronApplication) => app.windows().filter((p) => p.url().includes("window-lights.invalid")).length;

let origins: Origins;
let l: Launched | null = null;
let out = "";
test.beforeAll(async () => {
  origins = await startOrigins();
  out = join(test.info().project.outputDir, "windows-bar");
  mkdirSync(out, { recursive: true });
});
test.afterAll(async () => {
  await origins.close();
});
test.afterEach(async () => {
  await l?.app.close();
  l = null;
});

test("no page draws them: the shell's three work under a real mouse, over a page that drags all over", async () => {
  l = await launch(origins.web, origins.api);
  await l.page.waitForSelector("#h");
  const { app } = l;
  await l.page.addStyleTag({ content: "body{min-height:100vh;-webkit-app-region:drag}" });
  let g = await place(app, 900, 600, 80);
  // The page has the window whole.
  expect(await pageAt(app)).toEqual({ x: 0, y: 0, width: 900, height: 600 });
  expect(shellsUp(app)).toBe(1);
  await captureWindow(app, join(out, "shell.png"));

  await press(app, "zoom");
  await expect.poll(() => maximized(app)).toBe(true);
  await new Promise((r) => setTimeout(r, 500));
  await captureWindow(app, join(out, "shell-maximized.png"));
  await press(app, "zoom", true);
  await expect.poll(() => maximized(app)).toBe(false);

  // The strip moves the window, a double-click on it maximizes…
  g = await place(app, 900, 600, 80);
  await real(["drag", g.bounds.x + 200, g.bounds.y + 6, g.bounds.x + 280, g.bounds.y + 56, 600, 20], g);
  await expect.poll(async () => (await geometry(app)).bounds.x - g.bounds.x).toBeGreaterThan(60);
  g = await place(app, 900, 600, 80);
  await real(["dclick", g.bounds.x + 400, g.bounds.y + 6], g);
  await expect.poll(() => maximized(app)).toBe(true);
  // …and the window still resizes, from the 8 px outside its bounds.
  g = await place(app, 900, 600, 80);
  await real(["drag", g.bounds.x + 400, g.bounds.y - 3, g.bounds.x + 400, g.bounds.y - 43, 600, 20], g);
  await expect.poll(async () => (await geometry(app)).bounds.height - g.bounds.height, { message: "by its top edge" }).toBeGreaterThan(20);

  // Put at a size, the same one twice, it is still free to take another; not a
  // smaller one than its least.
  g = await place(app, 900, 600, 80);
  await place(app, 900, 600, 80);
  await real(["drag", g.bounds.x + g.bounds.width + 3, g.bounds.y + 300, g.bounds.x + g.bounds.width - 47, g.bounds.y + 300, 600, 20], g);
  await expect.poll(async () => g.bounds.width - (await geometry(app)).bounds.width, { message: "by its right edge" }).toBeGreaterThan(30);
  g = await place(app, 460, 600, 80);
  await real(["drag", g.bounds.x + g.bounds.width + 3, g.bounds.y + 300, g.bounds.x + 200, g.bounds.y + 300, 600, 20], g);
  await expect.poll(async () => (await geometry(app)).bounds.width, { message: "no narrower than a phone" }).toBe(390);

  await place(app, 900, 600, 80);
  await press(app, "minimize");
  await expect.poll(async () => (await geometry(app)).minimized).toBe(true);
  await place(app, 900, 600, 80);
  // Close puts the window away; Mafold keeps running.
  await press(app, "close");
  await expect.poll(() => visible(app)).toBe(false);
});

/** A page that draws them as the web app does (mafold-web WindowCaption.tsx). */
const drawn = (page: Page) =>
  page.evaluate(({ button, height }) => {
    const w = window as unknown as { __heard: unknown[]; mafoldHost: { on(ev: string, cb: (s: unknown) => void): void; windowControl(a: string): void; setWindowControls(on: boolean): void } };
    document.body.innerHTML =
      `<div style="position:fixed;inset:0 0 auto;height:${height}px;-webkit-app-region:drag"></div>` +
      `<div id="three" style="position:fixed;top:0;right:16px;display:flex">${["minimize", "zoom", "close"].map((a) => `<button data-a="${a}" style="width:${button}px;height:${height}px;padding:0;border:0;-webkit-app-region:no-drag"></button>`).join("")}</div>`;
    document.querySelectorAll<HTMLElement>("[data-a]").forEach((b) => (b.onclick = () => w.mafoldHost.windowControl(b.dataset.a!)));
    w.__heard = [];
    w.mafoldHost.on("window", (s) => {
      w.__heard.push(s);
      document.getElementById("three")!.style.right = (s as { square?: boolean }).square ? "0" : "16px";
    });
    w.mafoldHost.setWindowControls(true);
  }, WINDOWS_BAR);
const heard = (page: Page) => page.evaluate(() => (window as unknown as { __heard: unknown[] }).__heard.at(-1));

test("the page draws them: the shell's go away, each takes a press over its whole height, and the page hears the window go square", async () => {
  l = await launch(origins.web, origins.api);
  await l.page.waitForSelector("#h");
  const { app, page } = l;
  await place(app, 900, 600, 80);
  await drawn(page);
  await expect.poll(() => shellsUp(app)).toBe(0);
  await expect.poll(() => heard(page)).toEqual({ fullscreen: false });
  // Its first pixels too: Chromium would resize the window there.
  for (const y of [1, 4, 10]) {
    await place(app, 900, 600, 80);
    await press(app, "zoom", false, y);
    await expect.poll(() => maximized(app), { message: `the middle button, ${y} down` }).toBe(true);
    await expect.poll(() => heard(page)).toEqual({ fullscreen: false, square: true, maximized: true });
    await press(app, "zoom", true, y);
    await expect.poll(() => maximized(app), { message: `and back, ${y} down` }).toBe(false);
    await expect.poll(() => heard(page)).toEqual({ fullscreen: false });
  }
  await press(app, "close", false, 2);
  await expect.poll(() => visible(app)).toBe(false);
  // A new document draws none yet: the shell's are back.
  await page.reload();
  await expect.poll(() => shellsUp(app)).toBe(1);
});

test("full screen: the middle button leaves it; a clip that filled the screen gives the window back its size", async () => {
  l = await launch(origins.web, origins.api);
  await l.page.waitForSelector("#h");
  const { app, page } = l;
  const g = await place(app, 900, 600, 80);
  const full = () => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].isFullScreen());
  await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].setFullScreen(true));
  await expect.poll(full).toBe(true);
  await new Promise((r) => setTimeout(r, 500));
  await press(app, "zoom", true);
  await expect.poll(full).toBe(false);
  await expect.poll(async () => (await geometry(app)).bounds).toEqual(g.bounds);

  await page.evaluate(() => (document.body.innerHTML = `<button id="fill" onclick="document.documentElement.requestFullscreen()">fill</button>`));
  await page.click("#fill");
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await page.evaluate(() => document.exitFullscreen());
  await expect.poll(async () => (await geometry(app)).bounds).toEqual(g.bounds);
});

test("the site can't be reached: the offline page has the same three", async () => {
  const s = await start("http://127.0.0.1:9", origins.api);
  try {
    await expect.poll(() => s.app.windows().some((p) => p.url().includes("offline.html")), { timeout: 30_000 }).toBe(true);
    await place(s.app, 900, 600, 80);
    await captureWindow(s.app, join(out, "offline.png"));
    await press(s.app, "zoom");
    await expect.poll(() => maximized(s.app)).toBe(true);
  } finally {
    await s.app.close();
  }
});
