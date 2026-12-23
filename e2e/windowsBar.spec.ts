// Windows: the main window's title bar (src/main/windowsBar.ts, ops 12-23) — a
// strip behind the page, showing above it, with Windows' three buttons. Pressed
// with the system's own mouse: whether a point is a button or a piece of title
// bar is decided by Windows asking the window (WM_NCHITTEST), which a synthetic
// click skips. And looked at as Windows composites it, over another program's
// window of thin stripes: blurred, they are one grey.

import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication } from "@playwright/test";

import { WINDOWS_BAR } from "../src/main/windowsBarPlan";
import { launch, start, startOrigins, type Launched, type Origins } from "./fixtures";
import { captureWindow, geometry, mouse, place, run, type Geometry, type MouseCmd } from "./os/real";

type Frame = { bar: boolean; page: { x: number; y: number; width: number; height: number }; min: number[] };
type Hook = { frame(): Frame; openChatWindow(conv: string): void };
const frame = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { __mafoldTest: Hook }).__mafoldTest.frame());

/** The middle of each button, from the window's top right: how far in. */
const FROM_RIGHT = {
  round: { close: 35, zoom: 75, minimize: 115 },
  flat: { close: 24, zoom: 64, minimize: 104 },
  narrow: { close: 29, zoom: 57, minimize: 85 },
} as const;
type Look = keyof typeof FROM_RIGHT;
type Button = keyof (typeof FROM_RIGHT)["round"];

const real = async (cmd: MouseCmd, g: Geometry) => {
  expect(await mouse(cmd, g.scale), "the runner posts real mouse input").toEqual({ ok: true });
};
const at = (g: Geometry, look: Look, b: Button) => ({ x: g.content.x + g.content.width - FROM_RIGHT[look][b], y: g.content.y + WINDOWS_BAR.height / 2 });
const press = async (app: ElectronApplication, look: Look, b: Button) => {
  const g = await geometry(app);
  const p = at(g, look, b);
  await real(["click", p.x, p.y], g);
};
const maximized = async (app: ElectronApplication) => (await geometry(app)).maximized;
const visible = (app: ElectronApplication) => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].isVisible());
const barPage = (app: ElectronApplication) => app.windows().find((p) => p.url().includes("window-lights.invalid"))!;

test.skip(process.platform !== "win32", "Windows' own title bar");

const STRIPES = `Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$f = New-Object System.Windows.Forms.Form
$f.FormBorderStyle = 'None'; $f.ShowInTaskbar = $false; $f.WindowState = 'Maximized'
$b = New-Object System.Drawing.Bitmap 8, 8
$g = [System.Drawing.Graphics]::FromImage($b); $g.Clear([System.Drawing.Color]::Black); $g.FillRectangle([System.Drawing.Brushes]::White, 0, 0, 4, 8)
$f.BackgroundImage = $b; $f.BackgroundImageLayout = 'Tile'
$f.Add_Shown({ [Console]::Out.WriteLine('up') })
[System.Windows.Forms.Application]::Run($f)`;

let backdrop: ChildProcess | null = null;
let origins: Origins;
let l: Launched | null = null;
let out = "";
test.beforeAll(async () => {
  origins = await startOrigins();
  out = join(test.info().project.outputDir, "windows-bar");
  mkdirSync(out, { recursive: true });
  const p = spawn("powershell.exe", ["-NoProfile", "-STA", "-Command", STRIPES], { stdio: ["ignore", "pipe", "inherit"] });
  backdrop = p;
  await new Promise((up) => p.stdout.once("data", up));
});
test.afterAll(async () => {
  backdrop?.kill();
  await origins.close();
});
test.afterEach(async () => {
  await l?.app.close();
  l = null;
});

/** How bright the screen is over the window: `(x, y)` in it, 0–255. */
async function screen(app: ElectronApplication, name: string): Promise<(x: number, y: number) => number> {
  const file = join(out, `${name}.png`);
  const { bounds: b, scale } = await geometry(app);
  const [x, y, w, h] = [b.x, b.y, b.width, b.height].map((v) => Math.round(v * scale));
  const r = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Add-Type -AssemblyName System.Drawing; $b = New-Object System.Drawing.Bitmap ${w}, ${h}; [System.Drawing.Graphics]::FromImage($b).CopyFromScreen(${x}, ${y}, 0, 0, $b.Size); $b.Save('${file}')`]);
  expect(r.code, r.err).toBe(0);
  const px = Buffer.from(await app.evaluate(({ nativeImage }, f) => nativeImage.createFromPath(f).toBitmap().toString("base64"), file), "base64");
  return (cx, cy) => {
    const o = (Math.round(cy * scale) * w + Math.round(cx * scale)) * 4;
    return (px[o] + px[o + 1] + px[o + 2]) / 3;
  };
}
/** Darkest and brightest of `n` points across from `x`. */
const across = (px: (x: number, y: number) => number, x: number, y: number, n = 40) => {
  const v = Array.from({ length: n }, (_, i) => px(x + i, y));
  return [Math.min(...v), Math.max(...v)];
};
/** Filling the screen the bar has no round corners: it reaches both of them. */
async function expectBarSquare(app: ElectronApplication, name: string) {
  const g = await geometry(app);
  const px = await screen(app, name);
  const [x, y, w] = [g.content.x - g.bounds.x, g.content.y - g.bounds.y, g.content.width];
  const mid = px(x + w / 2, y + 2);
  for (const cx of [x + 2, x + w - 3]) expect(Math.abs(px(cx, y + 2) - mid), `${name}: the bar at ${cx}`).toBeLessThanOrEqual(6);
}
/** The page, and so the shell, in the light or the dark. */
const appearance = (app: ElectronApplication, a: "light" | "dark") => app.evaluate(({ nativeTheme }, t) => void (nativeTheme.themeSource = t), a);

test("above the page, and its three buttons work under a real mouse, on a page that drags all over", async () => {
  l = await launch(origins.web, origins.api);
  await l.page.waitForSelector("#h");
  const { app } = l;
  await l.page.addStyleTag({ content: "body{min-height:100vh;-webkit-app-region:drag}" });
  let g = await place(app, 900, 600, 80);
  expect(g.page.y - g.bounds.y).toBe(WINDOWS_BAR.height);
  expect(g.page.height).toBe(600 - WINDOWS_BAR.height);

  await press(app, "round", "zoom");
  await expect.poll(() => maximized(app)).toBe(true);
  await new Promise((r) => setTimeout(r, 500));
  await expectBarSquare(app, "maximized");
  await press(app, "flat", "zoom");
  await expect.poll(() => maximized(app)).toBe(false);

  // On the name the window moves…
  g = await place(app, 900, 600, 80);
  await real(["drag", g.bounds.x + 60, g.bounds.y + 11, g.bounds.x + 140, g.bounds.y + 61, 600, 20], g);
  await expect.poll(async () => (await geometry(app)).bounds.x - g.bounds.x).toBeGreaterThan(60);
  // …a double-click maximizes it…
  g = await place(app, 900, 600, 80);
  await real(["dclick", g.bounds.x + 400, g.bounds.y + 11], g);
  await expect.poll(() => maximized(app)).toBe(true);
  // …and its corner still resizes it, from the 8 px outside its bounds.
  g = await place(app, 900, 600, 80);
  const [right, bottom] = [g.bounds.x + g.bounds.width, g.bounds.y + g.bounds.height];
  await real(["drag", right + 3, bottom + 3, right + 63, bottom + 43, 600, 20], g);
  await expect.poll(async () => (await geometry(app)).bounds.width - g.bounds.width).toBeGreaterThan(40);

  g = await place(app, 900, 600, 80);
  await press(app, "round", "minimize");
  await expect.poll(async () => (await geometry(app)).minimized).toBe(true);
  await place(app, 900, 600, 80);
  // Close puts the window away; Mafold keeps running.
  await press(app, "round", "close");
  await expect.poll(() => visible(app)).toBe(false);
});

test("the page's top takes the mouse right under the bar: nothing of the bar drags behind it", async () => {
  l = await launch(origins.web, origins.api);
  await l.page.waitForSelector("#h");
  await l.page.evaluate(() => {
    document.body.innerHTML = `<button id="top" style="position:fixed;inset:0 0 auto;height:44px">top</button>`;
    document.getElementById("top")!.onclick = () => ((window as unknown as { __hit: number }).__hit = 1);
  });
  const g = await place(l.app, 900, 600, 80);
  await real(["click", g.page.x + 300, g.page.y + 8], g);
  await expect.poll(() => l!.page.evaluate(() => (window as unknown as { __hit?: number }).__hit)).toBe(1);
  expect((await geometry(l.app)).bounds).toEqual(g.bounds);
});

test("32 round and 3 in, light and dark, and the stripes behind it are blurred away; still so after a move", async () => {
  l = await launch(origins.web, origins.api);
  await l.page.waitForSelector("#h");
  const { app } = l;
  for (const look of ["light", "dark"] as const) {
    await appearance(app, look);
    for (const inset of [80, 130]) {
      await place(app, 700, 500, inset);
      await new Promise((r) => setTimeout(r, 700));
      const px = await screen(app, `${look}-${inset}`);
      // Beside the bar's round corner the stripes show, black and white (a little
      // of the window's shadow on them); on it they don't.
      const [dark, bright] = across(px, 0, 1, 8);
      expect(bright - dark, `${look}: behind the corner`).toBeGreaterThan(120);
      const [lo, hi] = across(px, 300, 11);
      expect(hi - lo, `${look}: along the bar ${lo}–${hi}`).toBeLessThanOrEqual(6);
      if (look === "light") expect(lo).toBeGreaterThan(205);
      else expect(hi).toBeLessThan(75);
      // Windows' effects on (the runner's are, by force): half white, half black behind.
      if (process.env.WINDOWS_EFFECTS && look === "light") expect(lo).toBeGreaterThan(226);
    }
  }
});

test("Windows' transparency effects off: solid, not see-through", async () => {
  const set = (on: number) =>
    run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Set-ItemProperty HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize EnableTransparency ${on} -Type DWord
Add-Type -Namespace S -Name M -MemberDefinition '[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr h, uint m, System.IntPtr w, string l, uint f, uint t, out System.IntPtr r);'
$r = [System.IntPtr]::Zero; [void][S.M]::SendMessageTimeout([System.IntPtr]0xffff, 0x1a, [System.IntPtr]::Zero, 'ImmersiveColorSet', 2, 2000, [ref]$r)`]);
  await set(0);
  try {
    l = await launch(origins.web, origins.api);
    await l.page.waitForSelector("#h");
    await appearance(l.app, "light");
    await place(l.app, 700, 500, 80);
    await new Promise((r) => setTimeout(r, 700));
    const px = await screen(l.app, "effects-off");
    const [lo, hi] = across(px, 300, 11);
    expect([lo, hi]).toEqual([255, 255]);
  } finally {
    await set(1);
  }
});

test("the unread count follows the page's title; a phone's width has the same bar", async () => {
  l = await launch(origins.web, origins.api);
  await l.page.waitForSelector("#h");
  const { app } = l;
  const count = () => barPage(app).evaluate(() => getComputedStyle(document.querySelector("i")!, "::after").content);
  await l.page.evaluate(() => (document.title = "(99+) Mafold"));
  await expect.poll(count).toBe('"(99+)"');
  await l.page.evaluate(() => (document.title = "Mafold"));
  await expect.poll(count).toBe('""');
  await l.page.evaluate(() => (document.title = "(12) Mafold"));
  await expect.poll(count).toBe('"(12)"');
  await place(app, 420, 640, 80);
  expect((await frame(app)).page).toEqual({ x: 0, y: WINDOWS_BAR.height, width: 420, height: 640 - WINDOWS_BAR.height });
  await new Promise((r) => setTimeout(r, 500));
  await captureWindow(app, join(out, "narrow.png"));
  await press(app, "narrow", "zoom");
  await expect.poll(() => maximized(app)).toBe(true);
});

test("full screen keeps the bar, its middle button leaves it; a clip filling the screen has none over it", async () => {
  l = await launch(origins.web, origins.api);
  await l.page.waitForSelector("#h");
  const { app, page } = l;
  const g = await place(app, 900, 600, 80);
  const full = () => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].isFullScreen());
  await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].setFullScreen(true));
  await expect.poll(full).toBe(true);
  expect((await frame(app)).page.y).toBe(WINDOWS_BAR.height);
  await new Promise((r) => setTimeout(r, 500));
  await expectBarSquare(app, "full-screen");
  await press(app, "flat", "zoom");
  await expect.poll(full).toBe(false);
  await expect.poll(async () => (await geometry(app)).bounds).toEqual(g.bounds);

  await page.evaluate(() => (document.body.innerHTML = `<button id="fill" onclick="document.documentElement.requestFullscreen()">fill</button>`));
  await page.click("#fill");
  await expect.poll(async () => (await frame(app)).page.y).toBe(0);
  await page.evaluate(() => document.exitFullscreen());
  await expect.poll(async () => (await frame(app)).page.y).toBe(WINDOWS_BAR.height);
  await expect.poll(async () => (await geometry(app)).bounds).toEqual(g.bounds);

  // A clip filled from a window already in full screen: out of both, at its own size.
  await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].setFullScreen(true));
  await expect.poll(full).toBe(true);
  await page.click("#fill");
  await expect.poll(async () => (await frame(app)).page.y).toBe(0);
  await page.evaluate(() => document.exitFullscreen());
  await expect.poll(async () => (await frame(app)).page.y).toBe(WINDOWS_BAR.height);
  if (await full()) await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].setFullScreen(false));
  await expect.poll(async () => (await geometry(app)).bounds).toEqual(g.bounds);
});

test("the site can't be reached: the offline page has the same bar", async () => {
  const s = await start("http://127.0.0.1:9", origins.api);
  try {
    await expect.poll(() => s.app.windows().some((p) => p.url().includes("offline.html")), { timeout: 30_000 }).toBe(true);
    await place(s.app, 900, 600, 80);
    await captureWindow(s.app, join(out, "offline.png"));
    await press(s.app, "round", "zoom");
    await expect.poll(() => maximized(s.app)).toBe(true);
  } finally {
    await s.app.close();
  }
});
