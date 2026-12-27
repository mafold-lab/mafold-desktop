// Windows: the count on the taskbar button (src/main/tray.ts), on the screen
// pixel for pixel as src/main/png.ts drew it. Electron's own setOverlayIcon
// shrinks it to 16×16 and gives its soft edge a grey ring (linsky's PC 12-25);
// native/windowShape.c `badge` hands it over as it is.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

import { badgeSize, badgeText, renderBadge } from "../src/main/png";
import { launch, startOrigins, type Launched, type Origins } from "./fixtures";
import { run } from "./os/real";

test.skip(process.platform !== "win32", "Windows' taskbar");

let origins: Origins;
let l: Launched;
let out = "";
test.beforeAll(async () => {
  origins = await startOrigins();
  out = join(test.info().project.outputDir, "taskbar-badge");
  mkdirSync(out, { recursive: true });
});
test.afterAll(() => origins.close());
test.beforeEach(async () => {
  l = await launch(origins.web, origins.api);
  await l.page.waitForSelector("#h");
});
test.afterEach(() => l.app.close());

const unread = (total: number) =>
  l.page.evaluate((n) => (window as unknown as { mafoldHost: { setUnread(u: unknown): void } }).mafoldHost.setUnread({ total: n, top: [] }), total);

type Shot = { width: number; height: number; px: Buffer };

/** The taskbar, as it is on the screen. */
async function taskbar(name: string): Promise<Shot> {
  const file = join(out, `${name}.png`);
  const r = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Add-Type -AssemblyName System.Drawing; Add-Type -Namespace T -Name B -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [StructLayout(LayoutKind.Sequential)] public struct R { public int l, t, r, b; } [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern System.IntPtr FindWindowW(string c, System.IntPtr t); [DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr h, out R r);'; [void][T.B]::SetProcessDPIAware(); $r = New-Object T.B+R; [void][T.B]::GetWindowRect([T.B]::FindWindowW('Shell_TrayWnd', [System.IntPtr]::Zero), [ref]$r); $b = New-Object System.Drawing.Bitmap ($r.r - $r.l), ($r.b - $r.t); [System.Drawing.Graphics]::FromImage($b).CopyFromScreen($r.l, $r.t, 0, 0, $b.Size); $b.Save('${file}')`]);
  expect(r.code, r.err).toBe(0);
  const s = await l.app.evaluate(({ nativeImage }, f) => {
    const i = nativeImage.createFromPath(f);
    return { ...i.getSize(), px: i.toBitmap().toString("base64") };
  }, file);
  return { width: s.width, height: s.height, px: Buffer.from(s.px, "base64") };
}

/** Whether all of the picture that isn't see-through is on it, dot for dot.
 *  Windows 10 shades the whole button, by up to 16 of 255. */
const SHADE = 24;
function find(shot: Shot, rgba: Uint8Array, size: number): string {
  const solid: [number, number, number, number, number][] = [];
  for (let i = 0; i < size * size; i++) if (rgba[i * 4 + 3] === 255) solid.push([i % size, Math.floor(i / size), rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]);
  for (let y = 0; y <= shot.height - size; y++) {
    for (let x = 0; x <= shot.width - size; x++) {
      const same = ([dx, dy, r, g, b]: (typeof solid)[number]) => {
        const o = ((y + dy) * shot.width + x + dx) * 4;
        return Math.abs(shot.px[o + 2] - r) <= SHADE && Math.abs(shot.px[o + 1] - g) <= SHADE && Math.abs(shot.px[o] - b) <= SHADE;
      };
      if (solid.every(same)) return "there";
    }
  }
  return "nowhere";
}

test("the count is on the taskbar as it was drawn, at the screen's scale, and gone at none", async () => {
  const { scale, dark } = await l.app.evaluate(({ nativeTheme, screen }) => ({ scale: screen.getPrimaryDisplay().scaleFactor, dark: nativeTheme.shouldUseDarkColorsForSystemIntegratedUI }));
  const size = badgeSize(scale);
  const drawn = (n: number) => renderBadge(badgeText(n), size, dark ? [0x20, 0x20, 0x20] : [0xf3, 0xf3, 0xf3]);
  const shown = async (n: number) => find(await taskbar(`${size}-${n}`), drawn(n), size);
  await unread(12);
  await expect.poll(() => shown(12), { timeout: 20_000 }).toBe("there");
  await unread(3);
  await expect.poll(() => shown(3), { timeout: 20_000 }).toBe("there");
  await unread(0);
  await expect.poll(() => shown(3), { timeout: 20_000 }).toBe("nowhere");
});
