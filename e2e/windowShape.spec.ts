// Windows: the window's own 30 corner (ops 12-22 「A · 跟 Mac 一样」), on the
// see-through window src/main/windowCorners.ts cuts and native/windowShape.c
// gives its shadow, snapping, maximizing and resize border back. The screen as
// Windows composites it, and Windows' own mouse and keys: Electron's answers say
// nothing of either.

import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication } from "@playwright/test";

import { WINDOW_CORNER } from "../src/shared/desktopHost.generated";
import { launch, startOrigins, type Launched, type Origins } from "./fixtures";
import { geometry, mouse, place, run, type Geometry, type MouseCmd, type Rect } from "./os/real";

test.skip(process.platform !== "win32", "Windows' own window shape");

const PAD = 44;
const PAGE = [0xee, 0xee, 0xee];
const BACK = 0x7f;

/** A flat grey over the desktop, another program's: a second window of the
 *  app's own would be the one the shell's lookups call the first. In front
 *  first, it lets any other program go there, which Windows leaves to it alone,
 *  and shuts the dialogs a runner opens about its paging file. */
const BACKDROP = `Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$f = New-Object System.Windows.Forms.Form
$f.FormBorderStyle = 'None'; $f.ShowInTaskbar = $false; $f.WindowState = 'Maximized'
$f.BackColor = [System.Drawing.Color]::FromArgb(${BACK}, ${BACK}, ${BACK})
Add-Type -Namespace B -Name W -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern System.IntPtr FindWindowW(string c, string t); [DllImport("user32.dll")] public static extern bool PostMessageW(System.IntPtr h, uint m, System.IntPtr w, System.IntPtr l); [DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(int pid);'
$t = New-Object System.Windows.Forms.Timer
$t.Interval = 300; $t.Add_Tick({ [void][B.W]::AllowSetForegroundWindow(-1); foreach ($n in 'System Properties', 'Performance Options', 'Virtual Memory') { $h = [B.W]::FindWindowW('#32770', $n); if ($h -ne [System.IntPtr]::Zero) { [void][B.W]::PostMessageW($h, 0x10, [System.IntPtr]::Zero, [System.IntPtr]::Zero) } } }); $t.Start()
$f.Add_Shown({ [Console]::Out.WriteLine('up') })
[System.Windows.Forms.Application]::Run($f)`;

let backdrop: ChildProcess | null = null;
let origins: Origins;
let l: Launched;
let out = "";
let seq = 0;
test.beforeAll(async () => {
  origins = await startOrigins();
  out = join(test.info().project.outputDir, "window-shape");
  mkdirSync(out, { recursive: true });
  const p = spawn("powershell.exe", ["-NoProfile", "-STA", "-Command", BACKDROP], { stdio: ["ignore", "pipe", "inherit"] });
  backdrop = p;
  await new Promise((up) => p.stdout.once("data", up));
});
test.afterAll(async () => {
  backdrop?.kill();
  await origins.close();
});
/** The window up at 700×500, its page one flat colour that drags. */
async function open(args: string[] = []) {
  l = await launch(origins.web, origins.api, {}, args);
  await l.page.waitForSelector("#h");
  await l.page.evaluate(() => (window as unknown as { mafoldHost: { setWindowLayout(x: string): void } }).mafoldHost.setWindowLayout("wide"));
  await l.page.evaluate(() => {
    document.body.innerHTML = "";
    document.documentElement.style.background = document.body.style.background = "#eee";
    document.body.style.cssText += ";margin:0;height:100vh;-webkit-app-region:drag";
  });
  // In front of the grey, or on Server 2022 every press below meets that. Where
  // Win+D or Win+M left neither in front, a press gives the grey its say again.
  await expect
    .poll(async () => {
      const g = await place(l.app, 700, 500, 80);
      const [x, y] = [g.bounds.x + 350, g.bounds.y + 250];
      const met = await under(x, y, g.scale);
      if (!met.startsWith("Chrome_")) {
        await real(["click", x, y], g);
        await new Promise((r) => setTimeout(r, 400));
      }
      return `${g.bounds.width} ${met}`;
    }, { timeout: 20_000 })
    .toMatch(/^700 Chrome_/);
}
test.beforeEach(() => open());
test.afterEach(async () => {
  await l.app.close();
});

const real = async (cmd: MouseCmd, g: Geometry) => {
  expect(await mouse(cmd, g.scale), "the runner posts real mouse input").toEqual({ ok: true });
};
const zoomed = async (app: ElectronApplication) => (await geometry(app)).maximized;
const green = () => l.page.evaluate(() => (window as unknown as { mafoldHost: { windowControl(a: string): void } }).mafoldHost.windowControl("zoom"));
const bounds = async () => (await geometry(l.app)).bounds;

/** The screen around `b`, in its coordinates (negative: outside it). */
async function shoot(b: Rect, name: string): Promise<(x: number, y: number) => number[]> {
  const file = join(out, `${String(++seq).padStart(2, "0")}-${name}.png`);
  const { scale } = await geometry(l.app);
  const [x, y, w, h] = [b.x - PAD, b.y - PAD, b.width + 2 * PAD, b.height + 2 * PAD].map((v) => Math.round(v * scale));
  const r = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Add-Type -AssemblyName System.Drawing; $b = New-Object System.Drawing.Bitmap ${w}, ${h}; [System.Drawing.Graphics]::FromImage($b).CopyFromScreen(${x}, ${y}, 0, 0, $b.Size); $b.Save('${file}')`]);
  expect(r.code, r.err).toBe(0);
  const px = Buffer.from(await l.app.evaluate(({ nativeImage }, f) => nativeImage.createFromPath(f).toBitmap().toString("base64"), file), "base64");
  return (cx, cy) => {
    const o = (Math.round((cy + PAD) * scale) * w + Math.round((cx + PAD) * scale)) * 4;
    return [px[o], px[o + 1], px[o + 2]];
  };
}
/** The class of the window the mouse meets there. */
async function under(x: number, y: number, scale: number): Promise<string> {
  const r = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [StructLayout(LayoutKind.Sequential)] public struct P { public int x, y; } [DllImport("user32.dll")] public static extern System.IntPtr WindowFromPoint(P p); [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassNameW(System.IntPtr h, System.Text.StringBuilder s, int n);'; [void][W.U]::SetProcessDPIAware(); $p = New-Object W.U+P; $p.x = ${Math.round(x * scale)}; $p.y = ${Math.round(y * scale)}; $s = New-Object System.Text.StringBuilder 200; [void][W.U]::GetClassNameW([W.U]::WindowFromPoint($p), $s, 200); $s.ToString()`]);
  return r.out.trim() || r.err.trim().slice(0, 300);
}
/** What of the frame native/windowShape.c draws round the window is on the
 *  screen: its shadow and its grip, asked of Windows. */
async function framed(): Promise<number> {
  const r = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Add-Type -Namespace F -Name W -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern System.IntPtr FindWindowExW(System.IntPtr p, System.IntPtr a, string c, System.IntPtr t); [DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr h);'; $z = [System.IntPtr]::Zero; $h = $z; $n = 0; while (($h = [F.W]::FindWindowExW($z, $h, 'MafoldWindowShape', $z)) -ne $z) { if ([F.W]::IsWindowVisible($h)) { $n++ } }; "n=$n"`]);
  const m = /n=(\d+)/.exec(r.out);
  expect(m, r.err).not.toBeNull();
  return Number(m![1]);
}
/** Win and a key, as a keyboard sends them. */
const winKey = async (vk: number) => {
  const r = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Add-Type -Namespace K -Name B -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte v, byte s, uint f, System.UIntPtr e);'; $z=[System.UIntPtr]::Zero; [K.B]::keybd_event(0x5B,0,0,$z); [K.B]::keybd_event(${vk},0,0,$z); Start-Sleep -Milliseconds 40; [K.B]::keybd_event(${vk},0,2,$z); [K.B]::keybd_event(0x5B,0,2,$z)`]);
  expect(r.code, r.err).toBe(0);
};
const isPage = (p: number[]) => p.every((v, i) => Math.abs(v - PAGE[i]) <= 3);

/** `d` in along each corner's diagonal. */
const corners = (b: Rect, d: number) => [[d, d], [b.width - 1 - d, d], [d, b.height - 1 - d], [b.width - 1 - d, b.height - 1 - d]] as const;

/** Round, on what's behind it, with a shadow under it. */
async function expectRound(name: string) {
  await new Promise((r) => setTimeout(r, 500));
  const b = await bounds();
  const at = await shoot(b, name);
  // A 30 circle stands 8.8 in on the diagonal.
  for (const [x, y] of corners(b, 6)) expect(isPage(at(x, y)), `${name}: outside the corner at ${x},${y}: ${at(x, y)}`).toBe(false);
  for (const [x, y] of corners(b, 6)) expect(Math.max(...at(x, y)), `${name}: what's behind shows at ${x},${y}`).toBeLessThanOrEqual(BACK + 2);
  for (const [x, y] of corners(b, 11)) expect(isPage(at(x, y)), `${name}: inside the corner at ${x},${y}: ${at(x, y)}`).toBe(true);
  expect(at(b.width / 2, b.height + 5)[0], `${name}: the shadow under it`).toBeLessThan(BACK - 8);
  expect(Math.abs(at(b.width / 2, b.height + PAD - 1)[0] - BACK), `${name}: the shadow ends`).toBeLessThanOrEqual(3);
}
/** Filling where it is to the corners. */
async function expectSquare(name: string) {
  await new Promise((r) => setTimeout(r, 500));
  const { content: c } = await geometry(l.app);
  const at = await shoot(c, name);
  for (const [x, y] of corners(c, 2)) expect(isPage(at(x, y)), `${name}: the page at ${x},${y}: ${at(x, y)}`).toBe(true);
}

test("30 round with its shadow, and so again after a move, a resize and minimizing", async () => {
  expect(await l.app.evaluate(() => (globalThis as unknown as { __mafoldTest: { frame(): { corners: number } } }).__mafoldTest.frame().corners)).toBe(WINDOW_CORNER);
  await expectRound("start");
  let g = await geometry(l.app);
  await real(["drag", g.bounds.x + 300, g.bounds.y + 30, g.bounds.x + 360, g.bounds.y + 70, 400, 15], g);
  expect((await bounds()).x - g.bounds.x).toBeGreaterThan(40);
  await expectRound("moved");
  // By the 8 outside the edges, where every window of Windows resizes.
  g = await geometry(l.app);
  const { x, y, width: w, height: h } = g.bounds;
  expect(await under(x + w + 3, y + h / 2, g.scale)).toBe("MafoldWindowShape");
  await real(["drag", x + w + 3, y + h / 2, x + w + 53, y + h / 2, 400, 15], g);
  expect((await bounds()).width - w, "by its right edge").toBeGreaterThan(35);
  await real(["drag", x - 3, y + h / 2, x - 43, y + h / 2, 400, 15], g);
  expect(x - (await bounds()).x, "by its left edge").toBeGreaterThan(25);
  await expectRound("resized");
  await l.app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].minimize());
  await expect.poll(async () => (await geometry(l.app)).minimized).toBe(true);
  await l.app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].restore());
  await expectRound("restored");
});

test("maximized by a double-click, the middle button and the screen's top: square, all of the work area, and back where it was", async () => {
  const g = await geometry(l.app);
  const top = { x: g.bounds.x + 300, y: g.bounds.y + 30 };
  const full = async (name: string) => {
    await expect.poll(() => zoomed(l.app), { message: name }).toBe(true);
    const now = await geometry(l.app);
    expect(now.content, name).toEqual(now.area);
    await expectSquare(name);
  };
  const back = async (name: string) => {
    await expect.poll(() => zoomed(l.app), { message: name }).toBe(false);
    await expect.poll(bounds, { message: name }).toEqual(g.bounds);
  };
  await real(["dclick", top.x, top.y], g);
  await full("double-click");
  await real(["dclick", top.x, g.area.y + 30], g);
  await back("double-click again");
  await green();
  await full("middle button");
  await green();
  await back("middle button again");
  await real(["drag", top.x, top.y, g.area.x + g.area.width / 2, g.area.y, 500, 15], g);
  await full("dragged to the top");
  await green();
  await back("middle button after the drag");
  await expectRound("back");
});

test("Win+Left snaps it: square on half the screen, round again after", async () => {
  const g = await geometry(l.app);
  const keys = `Add-Type -Namespace K -Name B -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte v, byte s, uint f, System.UIntPtr e);'; $z=[System.UIntPtr]::Zero; [K.B]::keybd_event(0x5B,0,0,$z); [K.B]::keybd_event(0x25,0,1,$z); Start-Sleep -Milliseconds 40; [K.B]::keybd_event(0x25,0,3,$z); [K.B]::keybd_event(0x5B,0,2,$z)`;
  expect((await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", keys])).code).toBe(0);
  await expect.poll(async () => (await bounds()).height).toBeGreaterThanOrEqual(g.area.height - 1);
  expect(Math.abs((await bounds()).width - g.area.width / 2)).toBeLessThanOrEqual(2);
  await expectSquare("snapped");
  // Windows offers the other half to another window, over everything, until told no.
  const no = `Add-Type -Namespace K -Name B -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte v, byte s, uint f, System.UIntPtr e);'; [K.B]::keybd_event(0x1B,0,0,[System.UIntPtr]::Zero); [K.B]::keybd_event(0x1B,0,2,[System.UIntPtr]::Zero)`;
  expect((await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", no])).code).toBe(0);
  await place(l.app, 700, 500, 80);
  await expectRound("unsnapped");
});

test("full screen is square and whole", async () => {
  await l.app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].setFullScreen(true));
  await expect.poll(async () => (await bounds()).height).toBeGreaterThan((await geometry(l.app)).area.height - 1);
  await expectSquare("full screen");
  await l.app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].setFullScreen(false));
  await expect.poll(async () => (await bounds()).width).toBe(700);
  await expectRound("out of full screen");
});

test("full screen from maximized covers the screen, and gives back the maximized window and the size under it", async () => {
  const g = await geometry(l.app);
  const full = (on: boolean) => l.app.evaluate(({ BaseWindow }, on) => BaseWindow.getAllWindows()[0].setFullScreen(on), on);
  await green();
  await expect.poll(() => zoomed(l.app)).toBe(true);
  for (const time of ["once", "twice"]) {
    await full(true);
    const screen = await l.app.evaluate(({ screen }) => screen.getPrimaryDisplay().bounds);
    await expect.poll(async () => (await geometry(l.app)).content, { message: `full screen ${time}` }).toEqual(screen);
    await expectSquare(`full screen ${time}`);
    await full(false);
    await expect.poll(() => zoomed(l.app), { message: `maximized again ${time}` }).toBe(true);
    const now = await geometry(l.app);
    expect(now.content).toEqual(now.area);
    await expectSquare(`maximized again ${time}`);
  }
  await green();
  await expect.poll(bounds).toEqual(g.bounds);
  await expectRound("its size again");
});

// The runners have no graphics card, so Chromium draws in software, and before
// Windows 11 that is another kind of window (native/windowShape.c `fit`) than
// a PC with a card has. Windows' own software card makes it the latter.
test("drawn by a graphics card it is as see-through after maximizing as before", async () => {
  await l.app.close();
  await open(["--ignore-gpu-blocklist", "--use-angle=d3d11-warp"]);
  expect(await l.app.evaluate(({ app }) => app.getGPUFeatureStatus().gpu_compositing)).toBe("enabled");
  await expectRound("by a card");
  await green();
  await expect.poll(() => zoomed(l.app)).toBe(true);
  await expectSquare("by a card, maximized");
  await green();
  await expect.poll(() => zoomed(l.app)).toBe(false);
  await expectRound("by a card, back");
});

// linsky's PC 12-23: the frame of the window's floating size stood over the
// maximized window, and on the desktop with the window put away. Windows hides
// what a window owns when it is minimized and shows it again with it, whatever
// the window comes back as.
test("its shadow is on the screen only round a floating window, whatever order it is minimized, maximized and put away in", async () => {
  test.setTimeout(300_000);
  type Do = "minimize" | "restore" | "maximize" | "unmaximize" | "hide" | "show" | "full" | "unfull" | "Win+D" | "Win+M";
  const steps: [string, [Do, number][]][] = [
    ["minimized and back", [["minimize", 0], ["restore", 2], ["hide", 0], ["show", 2]]],
    ["minimized, back maximized", [["minimize", 0], ["maximize", 0], ["hide", 0], ["show", 0], ["minimize", 0], ["restore", 0], ["unmaximize", 2]]],
    ["maximized, minimized, back", [["maximize", 0], ["minimize", 0], ["restore", 0], ["unmaximize", 2], ["maximize", 0]]],
    ["minimized, put away, opened", [["minimize", 0], ["hide", 0], ["restore", 2], ["hide", 0]]],
    ["put away and maximized", [["hide", 0], ["maximize", 0], ["unmaximize", 2]]],
    ["full screen, minimized", [["full", 0], ["minimize", 0], ["restore", 0], ["unfull", 2]]],
    ["the desktop shown", [["Win+D", 0], ["Win+D", 2], ["hide", 0], ["show", 2]]],
    ["the desktop shown, back maximized", [["Win+D", 0], ["maximize", 0], ["hide", 0]]],
    ["all minimized, back maximized", [["Win+M", 0], ["maximize", 0]]],
  ];
  const wrong: string[] = [];
  for (const [name, dos] of steps) {
    await place(l.app, 700, 500, 80);
    await expect.poll(framed, { message: `${name}: floating first` }).toBe(2);
    let done = "";
    for (const [what, frames] of dos) {
      if (what === "Win+D") await winKey(0x44);
      else if (what === "Win+M") await winKey(0x4d);
      else
        await l.app.evaluate(({ BaseWindow }, a) => {
          const w = BaseWindow.getAllWindows()[0];
          if (a === "full" || a === "unfull") w.setFullScreen(a === "full");
          else w[a]();
        }, what);
      await new Promise((r) => setTimeout(r, 700));
      done += `${done && ", "}${what}`;
      const n = await framed();
      if (n === frames) continue;
      const g = await geometry(l.app);
      wrong.push(`${name}: after ${done}: ${n} on the screen, not ${frames} (maximized ${g.maximized}, minimized ${g.minimized})`);
    }
  }
  expect(wrong).toEqual([]);
});

// The same PC, slowed down: the frame stood at the window's place while Windows
// was still growing the window into it.
test("its shadow comes once Windows has grown the window into its place", async () => {
  await expect.poll(framed).toBe(2);
  await l.app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].minimize());
  await expect.poll(framed).toBe(0);
  const watch = run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Add-Type -TypeDefinition 'using System; using System.Collections.Generic; using System.Diagnostics; using System.Runtime.InteropServices; public static class Watch {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowExW(IntPtr p, IntPtr a, string c, IntPtr t);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint c);
    [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr h, int i);
    public static string Run() {
      IntPtr shadow = IntPtr.Zero, h = IntPtr.Zero;
      while ((h = FindWindowExW(IntPtr.Zero, h, "MafoldWindowShape", IntPtr.Zero)) != IntPtr.Zero) if ((GetWindowLongW(h, -20) & 0x20) != 0) shadow = h;
      IntPtr win = GetWindow(shadow, 4);
      Stopwatch t = Stopwatch.StartNew(); double up = -1;
      while (t.ElapsedMilliseconds < 20000) {
        if (up < 0 && !IsIconic(win)) up = t.Elapsed.TotalMilliseconds;
        if (up >= 0 && IsWindowVisible(shadow)) return "after=" + (int)(t.Elapsed.TotalMilliseconds - up);
        System.Threading.Thread.Sleep(1);
      }
      return "after=never, up=" + up;
    } }'; [Watch]::Run()`]);
  await new Promise((r) => setTimeout(r, 5000)); // the compiler of the line above
  await l.app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].restore());
  const r = await watch;
  const after = Number(/after=(\d+)/.exec(r.out)?.[1]);
  expect(after, `${r.out}${r.err}`).toBeGreaterThan(150);
  expect(after).toBeLessThan(1000);
  await expectRound("back, with its shadow");
});
