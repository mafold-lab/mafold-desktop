// The release lanes, end to end in a real shell (ops 12-22): a feed folder as
// scripts/r2-publish.sh leaves it after a cut — nightly's files on the new
// build, stable's on this one — served over http, electron-updater itself
// reading it. A computer on nightly takes the new build; one on stable is told
// there is nothing, and goes on being told so until the build is promoted.

import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { version as HERE } from "../package.json";
import { launch, startOrigins, type Launched, type Origins } from "./fixtures";

type HostUpdate = { current: string; phase: string; next?: string; checkedAt?: number };
type Host = { caps: string[]; update: { state(): Promise<HostUpdate>; setLane(lane: string): void } };

const NEXT = "99.0.0";
const INSTALLER = Buffer.from("not a real installer: e2e downloads it and never runs it");
const FILE = { darwin: `Mafold-${NEXT}-${process.arch}-mac.zip`, win32: `Mafold-Setup-${NEXT}.exe` }[process.platform as string] ?? `Mafold-${NEXT}.AppImage`;

const feedOf = (version: string) => {
  const sha512 = createHash("sha512").update(INSTALLER).digest("base64");
  return `version: ${version}\nfiles:\n  - url: ${FILE}\n    sha512: ${sha512}\n    size: ${INSTALLER.length}\npath: ${FILE}\nsha512: ${sha512}\nreleaseDate: '2026-12-22T00:00:00.000Z'\n`;
};

let origins: Origins;
let feed: Server;
let base = "";
let asked: string[] = [];
let stable = HERE;
let l: Launched | null = null;

test.beforeAll(async () => {
  origins = await startOrigins();
  feed = createServer((req, res) => {
    const name = new URL(req.url!, "http://x").pathname.slice(1);
    asked.push(name);
    const body = /^beta(-mac|-linux)?\.yml$/.test(name) ? feedOf(NEXT) : /^latest(-mac|-linux)?\.yml$/.test(name) ? feedOf(stable) : name === FILE ? INSTALLER : null;
    res.writeHead(body ? 200 : 404).end(body ?? "");
  });
  await new Promise<void>((r) => feed.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(feed.address() as AddressInfo).port}/`;
});
test.afterAll(async () => {
  feed.close();
  await origins.close();
});
test.beforeEach(() => {
  asked = [];
  stable = HERE;
});
test.afterEach(async () => {
  await l?.app.close();
  l = null;
});

async function open(userData: string): Promise<Launched> {
  // Where electron-updater keeps a download; a packaged app carries its own.
  writeFileSync(join(userData, "dev-app-update.yml"), "updaterCacheDirName: mafold-e2e-updater\n");
  l = await launch(origins.web, origins.api, { MAFOLD_DESKTOP_USER_DATA: userData, MAFOLD_DESKTOP_TEST_UPDATE_FEED: base });
  await l.page.waitForSelector("#h");
  return l;
}
const setLane = (lane: string) => l!.page.evaluate((x) => (window as unknown as { mafoldHost: Host }).mafoldHost.update.setLane(x), lane);
const heard = () => l!.page.evaluate(() => (window as unknown as { __update: HostUpdate[] }).__update);
const feeds = () => asked.filter((n) => n.endsWith(".yml")).map((n) => n.replace(/(-mac|-linux)?\.yml$/, ""));
const profileDir = () => mkdtempSync(join(tmpdir(), "mafold-lane-"));

test("signed in with the flag: nightly is asked at once and its build is taken", async () => {
  const dir = profileDir();
  await open(dir);
  expect(await l!.page.evaluate(() => (window as unknown as { mafoldHost: Host }).mafoldHost.caps.includes("update-lane"))).toBe(true);
  await setLane("nightly");
  await expect.poll(async () => (await heard()).some((u) => u.next === NEXT)).toBe(true);
  // The bytes, checked against the feed's sha512, all the way to "restart to
  // update" — where the platform lets an unsigned test app get there (macOS
  // hands the zip to Squirrel, which wants a signature; Linux isn't shipped).
  if (process.platform === "win32") await expect.poll(async () => (await heard()).at(-1), { timeout: 30_000 }).toMatchObject({ phase: "ready", next: NEXT });
  expect(new Set(feeds())).toEqual(new Set(["beta"]));

  // The next launch is on nightly before any page has said so.
  await l!.app.close();
  asked = [];
  await open(dir);
  await expect.poll(feeds, { timeout: 30_000 }).toContain("beta");
  expect(feeds()).not.toContain("latest");
});

test("everyone else: the same cut offers nothing, until it is promoted", async () => {
  await open(profileDir());
  await setLane("stable");
  await expect.poll(feeds, { timeout: 30_000 }).toEqual(["latest"]); // the check 15 s after launch
  await expect.poll(async () => (await heard()).at(-1)).toMatchObject({ phase: "idle", checkedAt: expect.any(Number) });
  expect((await heard()).some((u) => u.next)).toBe(false);

  await l!.app.close();
  asked = [];
  stable = NEXT; // promoted
  await open(profileDir());
  await expect.poll(async () => (await heard()).some((u) => u.next === NEXT), { timeout: 30_000 }).toBe(true);
  expect(new Set(feeds())).toEqual(new Set(["latest"]));
});
