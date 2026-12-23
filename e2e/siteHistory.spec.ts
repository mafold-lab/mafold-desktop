// Where the sites' tabs go, in the real shell (cap `site-history`; ops 12-22
// «地址栏和搜索框的联想»): what a tab stood on completes what is typed, only
// once the page turned it on, never from an incognito tab, kept over a restart,
// and gone when it is taken out or the sites' data is cleared.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { launch, profile, startOrigins, startShots, type Launched, type Origins } from "./fixtures";
import type { MafoldHost, SiteFound } from "../src/shared/desktopHost.generated";

let origins: Origins;
let l: Launched;
let dir: string;

const start = async () => {
  l = await launch(origins.web, origins.api, { MAFOLD_DESKTOP_USER_DATA: dir });
  await l.page.waitForSelector("#h");
};

test.beforeAll(async () => {
  origins = await startOrigins();
});
test.afterAll(async () => {
  await origins.close();
});
test.beforeEach(async () => {
  dir = profile({});
  await start();
});
test.afterEach(async () => {
  await l.app.close();
});

const open = (path: string, partition = "persist:mafold-sites") =>
  l.page.evaluate(
    (a) => {
      document.querySelector("webview")?.remove();
      const w = document.createElement("webview");
      w.setAttribute("src", a.src);
      w.setAttribute("partition", a.partition);
      w.style.cssText = "position:fixed;left:0;top:0;width:640px;height:480px;display:flex";
      document.body.append(w);
    },
    { src: `${origins.api}${path}`, partition },
  );
const keep = () => l.page.evaluate(() => (window as unknown as { mafoldHost: MafoldHost }).mafoldHost.history!.keep(true));
const find = (typed: string, id = "default") =>
  l.page.evaluate(([p, t]) => (window as unknown as { mafoldHost: MafoldHost }).mafoldHost.history!.find(p, t), [id, typed] as const) as Promise<SiteFound>;
const titles = async (typed: string) => {
  const f = await find(typed);
  return [...(f.complete ? [f.complete.title] : []), ...f.pages.map((p) => p.title)];
};
/** Longer than a page has to stand to have been there (SETTLE_MS). */
const stand = () => new Promise((r) => setTimeout(r, 1500));

test("a page a tab stood on is found by its name, with its icon, and after a restart", async () => {
  expect(await l.page.evaluate(() => (window as unknown as { mafoldHost: MafoldHost }).mafoldHost.caps)).toContain("site-history");
  await keep();
  // Gone to by its address: that is what the box completes to later. A link
  // followed once isn't (siteHistoryFind.ts).
  await l.page.evaluate((url) => (window as unknown as { mafoldHost: MafoldHost }).mafoldHost.history!.went("default", url), `${origins.api}/titled`);
  await open("/titled");
  await expect.poll(() => titles("own title")).toEqual(["The site's own title"]);
  await expect.poll(async () => (await find("own title")).pages[0]?.icon).toMatch(/^data:image\/png/);
  expect((await find("127.0")).complete?.text).toMatch(/^127\.0\.0\.1/);
  // Another profile's history is its own.
  expect((await find("own title", "p-00000001")).pages).toEqual([]);

  await l.app.close();
  await start();
  // Nothing is answered until the page turns it on.
  expect(await titles("own title")).toEqual([]);
  await keep();
  expect(await titles("own title")).toEqual(["The site's own title"]);
});

test("nothing before the page turns it on, and nothing from an incognito tab", async () => {
  await open("/titled");
  await stand();
  await keep();
  expect(await titles("own title")).toEqual([]);
  await open("/next", "mafold-sites-incognito");
  await stand();
  expect(await titles("next page")).toEqual([]);
});

test("taken out it is gone, and clearing the sites' data takes the rest", async () => {
  await keep();
  await open("/titled");
  await expect.poll(() => titles("own title")).toEqual(["The site's own title"]);
  await open("/next");
  await expect.poll(() => titles("next page")).toEqual(["The next page"]);
  await l.page.evaluate((url) => (window as unknown as { mafoldHost: MafoldHost }).mafoldHost.history!.forget("default", url), `${origins.api}/titled`);
  expect(await titles("own title")).toEqual([]);
  expect(await titles("next page")).toEqual(["The next page"]);
  await l.page.evaluate(() => (window as unknown as { mafoldHost: MafoldHost }).mafoldHost.clearSiteData!());
  expect(await titles("next page")).toEqual([]);
});

// The real screens in the real shell (the shots page, as sitePage.spec.ts has it).
const WEB_DIR = process.env.MAFOLD_DESKTOP_SHOTS_PAGE ?? join(__dirname, "web");

test("typed in the address row of the real page: completed, offered, gone to", async () => {
  test.skip(!existsSync(join(WEB_DIR, "harness.js")), `no shots page at ${WEB_DIR}`);
  await l.app.close();
  const shots = (await startShots(WEB_DIR))!;
  try {
    const layout = { signedIn: true, chat: true, flags: { appBeside: true, inAppBrowser: true, tabMode: true } };
    l = await launch(shots.web, "http://127.0.0.1:9", { MAFOLD_DESKTOP_USER_DATA: dir, MAFOLD_DESKTOP_START_PATH: `/app?layout=${encodeURIComponent(JSON.stringify(layout))}` });
    const page = l.page;
    await page.getByText("Peer", { exact: true }).first().waitFor({ state: "visible", timeout: 30_000 });
    await l.app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].setSize(1440, 900));
    const host = new URL(origins.api).host;
    await page.evaluate((href) => {
      const a = document.createElement("a");
      Object.assign(a, { id: "the-link", href, target: "_blank", rel: "noopener noreferrer", textContent: "a link in a message" });
      a.style.cssText = "position:fixed;left:380px;bottom:120px;z-index:9;padding:8px";
      document.body.append(a);
    }, `${origins.api}/titled`);
    await page.click("#the-link");
    // It has to stand there a moment to have been there.
    await expect.poll(() => titles("own title")).toEqual(["The site's own title"]);
    const address = page.getByRole("combobox", { name: "Address" });
    await page.getByRole("button", { name: "Address" }).click();
    await address.fill(`${origins.api}/next`);
    await address.press("Enter");
    await expect.poll(() => titles("next page")).toEqual(["The next page"]);

    // The address was typed, so its first letters are enough now.
    await page.getByRole("button", { name: "Address" }).click();
    await address.press("ControlOrMeta+a");
    await address.pressSequentially(host.slice(0, 5));
    await expect(page.getByTestId("address-tail")).toContainText(host);
    await expect(address).toHaveValue(host.slice(0, 5));
    const rows = page.getByTestId("address-rows").getByRole("option");
    await expect(rows.first()).toContainText(host);
    await expect(rows.filter({ hasText: "The site's own title" })).toBeVisible();
    const out = join(test.info().project.outputDir, "site-history");
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "address.png"), await page.screenshot());
    await rows.filter({ hasText: "The site's own title" }).click();
    const at = () => l.app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((w) => w.getType() === "webview").map((w) => w.getURL()));
    await expect.poll(at).toEqual([`${origins.api}/titled`]);
    await expect(page.getByTestId("address-rows")).toHaveCount(0);
  } finally {
    await shots.close();
  }
});
