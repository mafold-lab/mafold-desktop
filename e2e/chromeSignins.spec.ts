// Chrome's sign-ins through the Mafold Browser Import extension, end to end
// (cap `browser-profiles` off the Mac; ops 12-22 «windows登陆态可以搬吧»): a real
// Chromium with the real extension, Chrome's own native messaging, the host
// program it starts, and the real shell. The one thing stood in for is Chrome's
// question about the sites: nothing outside Chrome can press Allow on it, so
// this copy of the extension has them already.

import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";

import { extensionIn } from "../src/main/browserProfiles/extension/install";
import { launch, profile, startOrigins, type Launched, type Origins } from "./fixtures";

test.skip(process.platform === "darwin", "the Mac reads Chrome's cookies itself");
test.skip(!process.env.CI && !existsSync(chromium.executablePath()), "no Chromium here: npx playwright install chromium");

type Result = { ok: true; sites: number; cookies: number } | { ok: false; error: string };
type Host = {
  browsers: { list(): Promise<{ id: string; via?: string; sites: number | null }[]>; sites(id: string): Promise<{ ok: boolean; sites?: { site: string }[] }>; cancel(): void };
  profiles: { import(id: string, source: string, sites?: string[]): Promise<Result>; unimport(id: string, source: string): Promise<boolean>; list(): Promise<{ id: string; imports: { source: string; via?: string; sites?: string[] }[] }[]> };
};

let origins: Origins;
let x: Launched;
let chrome: BrowserContext;
let base: string;
let ext: string;

const until = Math.floor(Date.now() / 1000) + 86_400;
const cookie = (domain: string, name: string, value: string) => ({ domain, name, value, path: "/", secure: true, httpOnly: true, sameSite: "Lax" as const, expires: until });

/** What Mafold's browser holds, as `host name=value`. */
const held = () =>
  x.app.evaluate(async ({ session }) => (await session.fromPartition("persist:mafold-sites").cookies.get({})).map((c) => `${c.domain} ${c.name}=${c.value}`).sort());

/** Start an import on the page; what came of it is read with `came`. */
const ask = (sites?: string[]) =>
  x.page.evaluate((s) => {
    const w = window as unknown as { mafoldHost: Host; __came: unknown };
    w.__came = null;
    void w.mafoldHost.profiles.import("default", "chrome:Default", s ?? undefined).then((r) => (w.__came = r));
  }, sites);
const came = () => x.page.evaluate(() => (window as unknown as { __came: Result | null }).__came);

/** The extension's page Mafold had Chrome open. */
async function asked(): Promise<Page> {
  const find = () => chrome.pages().find((p) => /^chrome-extension:.*\/import\.html#/.test(p.url()) && !p.isClosed());
  await expect.poll(() => !!find(), { timeout: 30_000 }).toBe(true);
  return find()!;
}

/** Chrome's next hand-over now, not in a minute. */
const syncNow = async () => {
  const w = chrome.serviceWorkers()[0] ?? (await chrome.waitForEvent("serviceworker"));
  await w.evaluate(() => (globalThis as unknown as { chrome: { alarms: { create(n: string, o: object): Promise<void> } } }).chrome.alarms.create("sync", { when: Date.now() }));
};

test.beforeEach(async () => {
  test.setTimeout(120_000);
  origins = await startOrigins();
  base = mkdtempSync(join(tmpdir(), "mafold-chrome-"));
  ext = mkdtempSync(join(tmpdir(), "mafold-ext-"));
  cpSync(join(__dirname, "..", "browser-ext"), ext, { recursive: true });
  const file = join(ext, "manifest.json");
  const { optional_host_permissions, ...manifest } = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify({ ...manifest, host_permissions: optional_host_permissions }));
  chrome = await chromium.launchPersistentContext(base, { headless: false, locale: "en-US", args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  // Chromium writes a fresh profile down some ten seconds in; the shell reads there that the extension is on.
  await expect
    .poll(() => extensionIn(join(base, "Default")), { timeout: 40_000 })
    .toBeTruthy();
  await chrome.addCookies([cookie(".github.com", "sid", "one"), cookie("mail.example.org", "in", "yes"), cookie(".tracker.net", "t", "1")]);
  x = await launch(origins.web, origins.api, {
    MAFOLD_DESKTOP_USER_DATA: profile({}),
    MAFOLD_DESKTOP_TEST_CHROME: chromium.executablePath(),
    MAFOLD_DESKTOP_TEST_CHROME_BASE: base,
  });
  await x.page.waitForSelector("#h");
});
test.afterEach(async () => {
  await x?.app.close();
  await chrome?.close();
  await origins.close();
  for (const d of [base, ext]) rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

test("Share in Chrome brings every sign-in in, and they stay in step until it is taken out", async () => {
  expect(await x.page.evaluate(() => (window as unknown as { mafoldHost: Host }).mafoldHost.browsers.list())).toMatchObject([{ id: "chrome:Default", via: "extension", sites: null }]);
  await ask();
  const page = await asked();
  await expect(page.locator("#title")).toHaveText("Share Chrome's sign-ins with Mafold?");
  await page.screenshot({ path: test.info().outputPath("ask.png") });
  await page.click("#share");
  await expect(page.locator("#title")).toHaveText("Shared");
  await expect.poll(came).toMatchObject({ ok: true, sites: 3, cookies: 3 });
  expect(await held()).toEqual([".github.com sid=one", ".tracker.net t=1", "mail.example.org in=yes"]);

  // Signed in again on one, out of another.
  await chrome.addCookies([cookie(".github.com", "sid", "two")]);
  await chrome.clearCookies({ domain: "mail.example.org" });
  await syncNow();
  await expect.poll(held, { timeout: 20_000 }).toEqual([".github.com sid=two", ".tracker.net t=1"]);

  // Out of Mafold: what came goes, and the extension is told to stop.
  expect(await x.page.evaluate(() => (window as unknown as { mafoldHost: Host }).mafoldHost.profiles.unimport("default", "chrome:Default"))).toBe(true);
  expect(await held()).toEqual([]);
  await chrome.addCookies([cookie(".github.com", "sid", "three")]);
  await syncNow();
  await new Promise((r) => setTimeout(r, 3_000));
  expect(await held()).toEqual([]);
});

test("only the sites picked are asked for, and only they come", async () => {
  await ask(["github.com"]);
  const page = await asked();
  await expect(page.locator("#sites li")).toHaveText(["github.com"]);
  await page.click("#share");
  await expect.poll(came).toMatchObject({ ok: true, sites: 1, cookies: 1 });
  await chrome.addCookies([cookie(".tracker.net", "t", "2"), cookie(".github.com", "sid", "two")]);
  await syncNow();
  await expect.poll(held, { timeout: 20_000 }).toEqual([".github.com sid=two"]);
  const [p] = await x.page.evaluate(() => (window as unknown as { mafoldHost: Host }).mafoldHost.profiles.list());
  expect(p.imports).toMatchObject([{ source: "chrome:Default", via: "extension", sites: ["github.com"] }]);
});

test("Not now, a closed tab and Cancel bring nothing in", async () => {
  await ask();
  await (await asked()).click("#no");
  await expect.poll(came).toEqual({ ok: false, error: "declined" });
  for (const p of chrome.pages()) if (p.url().startsWith("chrome-extension:")) await p.close();

  await ask();
  const again = await asked();
  await expect(again.locator("#share")).toBeVisible();
  await again.close();
  await expect.poll(came).toEqual({ ok: false, error: "declined" });

  await ask();
  const third = await asked();
  await expect(third.locator("#share")).toBeVisible();
  await x.page.evaluate(() => (window as unknown as { mafoldHost: Host }).mafoldHost.browsers.cancel());
  await expect.poll(came).toEqual({ ok: false, error: "declined" });
  expect(await held()).toEqual([]);
});

test("the sites to pick from are where Chrome has been, read while it runs", async () => {
  const p = await chrome.newPage();
  await p.goto(`${origins.api}/opened`);
  await expect
    .poll(async () => (await x.page.evaluate(() => (window as unknown as { mafoldHost: Host }).mafoldHost.browsers.sites("chrome:Default"))).sites?.map((s) => s.site), { timeout: 20_000 })
    .toEqual(["127.0.0.1"]);
});
