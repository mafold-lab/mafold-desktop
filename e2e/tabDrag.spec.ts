// The window in its tabs (flag tabMode) moves by its blanks, under a real mouse
// (ops 12-23 «现在这个窗口很难拖动»): the tabs' column past its last row and the
// strip over its pills, and the page's bar past the address. What is pressed
// there still takes its press. The real shell and the real web screens (the
// shots page, as phoneWidth.spec.ts has it); no posted mouse on Linux.

import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { launch, startOrigins, startShots } from "./fixtures";
import { captureWindow, geometry, mouse, OS, place } from "./os/real";

const WEB_DIR = process.env.MAFOLD_DESKTOP_SHOTS_PAGE ?? join(__dirname, "web");

test("in its tabs the window is dragged by the column's blanks and the page's bar", async () => {
  test.skip(OS === "linux", "no posted mouse on Linux");
  test.skip(!existsSync(join(WEB_DIR, "harness.js")), `no shots page at ${WEB_DIR}`);
  test.setTimeout(300_000);
  const origins = await startOrigins();
  const shots = (await startShots(WEB_DIR))!;
  const layout = { signedIn: true, chat: true, flags: { appBeside: true, inAppBrowser: true, tabMode: true } };
  const l = await launch(shots.web, "http://127.0.0.1:9", { MAFOLD_DESKTOP_START_PATH: `/app?layout=${encodeURIComponent(JSON.stringify(layout))}` });
  try {
    const { page } = l;
    await page.getByText("Peer", { exact: true }).first().waitFor({ state: "visible", timeout: 30_000 });
    let g = await place(l.app, 1200, 760, 100);
    await page.evaluate((url) => (window as unknown as { __lights: { siteTab(url: string, home: "dock"): void } }).__lights.siteTab(url, "dock"), `${origins.api}/titled`);
    const pill = page.getByTestId("tab-owner");
    await pill.waitFor({ state: "visible" });
    await page.waitForTimeout(1200);
    const out = join(test.info().project.outputDir, "tab-drag");
    mkdirSync(out, { recursive: true });
    await captureWindow(l.app, join(out, `${OS}.png`));

    const box = async (selector: string) => (await page.locator(selector).first().boundingBox())!;
    const column = await box("[data-testid=tab-column]");
    const head = (await pill.boundingBox())!;
    const bar = await box("[data-testid=tab-card] [data-site-bar]");
    const address = (await page.getByRole("button", { name: "Address" }).boundingBox())!;
    const middle = (b: { x: number; y: number; width: number; height: number }): [number, number] => [Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)];
    const at = (p: [number, number]): [number, number] => [g.page.x + p[0], g.page.y + p[1]];

    // The positive control: a real press on the pill lists the owners.
    const pressed = await mouse(["click", ...at(middle(head))], g.scale);
    test.skip(!pressed.ok, pressed.ok ? "" : `no posted mouse here: ${pressed.reason}`);
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);

    const blanks: Record<string, [number, number]> = {
      "the column under its last row": [Math.round(column.x + column.width / 2), Math.round(column.y + column.height * 0.6)],
      "the strip over the owner's pill": [middle(head)[0], Math.round(head.y - 3)],
      "the page's bar past the address": [Math.round(address.x + address.width + 40), middle(bar)[1]],
    };
    for (const [name, p] of Object.entries(blanks)) {
      const before = (await geometry(l.app)).bounds;
      const [x, y] = at(p);
      expect((await mouse(["drag", x, y, x + 80, y + 50, 700, 24], g.scale)).ok, name).toBe(true);
      await page.waitForTimeout(400);
      const after = (await geometry(l.app)).bounds;
      expect.soft(Math.abs(after.x - before.x - 80), `${name} at ${p}: moved ${after.x - before.x}, ${after.y - before.y}`).toBeLessThanOrEqual(12);
      expect.soft(Math.abs(after.y - before.y - 50), `${name} at ${p}: moved ${after.x - before.x}, ${after.y - before.y}`).toBeLessThanOrEqual(12);
      g = await place(l.app, 1200, 760, 100);
    }

    // The address still opens its box, and the window stays.
    const still = (await geometry(l.app)).bounds;
    await mouse(["click", ...at(middle(address))], g.scale);
    await expect(page.getByRole("combobox", { name: "Address" })).toBeVisible();
    expect((await geometry(l.app)).bounds).toEqual(still);
  } finally {
    await l.app.close();
    await shots.close();
    await origins.close();
  }
});
