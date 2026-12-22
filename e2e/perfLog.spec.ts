// The performance log (cap `perf-log`, perfLog.ts): turned on by the page, it
// writes a line a second about every process and window, what the page says
// about itself, and a Chrome trace summed per process — into userData — and a
// restart picks it up again before the page asks.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { launch, startOrigins, type Launched, type Origins } from "./fixtures";

type Host = {
  caps: string[];
  perfLog: { set(on: boolean): void; state(s: unknown): void; info(): Promise<{ on: boolean; bytes: number; days: number; since: number | null } | null> };
};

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

const day = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const lines = (userData: string): Record<string, unknown>[] => {
  const file = join(userData, "perf-log", `${day()}.jsonl`);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((s) => JSON.parse(s) as Record<string, unknown>);
};

test("the page turns it on: a line a second, the page's own state, a trace — and a restart keeps logging", async () => {
  test.setTimeout(90_000);
  expect(await l.page.evaluate(() => (window as unknown as { mafoldHost: Host }).mafoldHost.caps.includes("perf-log"))).toBe(true);
  await l.page.evaluate(() => (window as unknown as { mafoldHost: Host }).mafoldHost.perfLog.set(true));
  await l.page.evaluate(() =>
    (window as unknown as { mafoldHost: Host }).mafoldHost.perfLog.state({
      key: "main",
      conv: "0f8fad5b-d9cb-469f-a165-70867728950e",
      channel: null,
      open: [],
      visible: true,
      focused: true,
      liveHere: 0,
      liveAll: 0,
      anims: [{ name: "spin", el: "div.x", n: 1, inf: true, ms: 800 }],
      frames: [{ origin: "srcdoc", n: 1 }],
      webviews: 0,
      nodes: 12,
      heapMb: 3,
      loaf: { n: 0, ms: 0, worst: 0 },
    }),
  );

  // A second's sample names the shell, the GPU and the window's page, and the window.
  await expect.poll(() => lines(l.dirs.userData).filter((x) => x.k === "s").length, { timeout: 15_000 }).toBeGreaterThan(2);
  const all = lines(l.dirs.userData);
  expect(all[0]).toMatchObject({ k: "e", ev: "on" });
  const s = all.filter((x) => x.k === "s").at(-1) as { p: { l: string; cpu: number; mb: number }[]; w: { l: string }[]; idle: number };
  const kinds = s.p.map((p) => p.l);
  expect(kinds).toContain("main");
  expect(kinds.some((k) => k.includes("page"))).toBe(true);
  expect(s.w.map((w) => w.l)).toContain("main");
  expect(s.p.every((p) => Number.isFinite(p.cpu) && p.cpu >= 0)).toBe(true);
  expect(typeof s.idle).toBe("number");

  // What the page said, under its window.
  const pg = all.find((x) => x.k === "pg") as { w: string; conv: string; anims: unknown[]; nodes: number } | undefined;
  expect(pg).toMatchObject({ w: "main", conv: "0f8fad5b-d9cb-469f-a165-70867728950e", nodes: 12 });

  // The first trace runs at once while a window shows, summed per process.
  await expect.poll(() => lines(l.dirs.userData).some((x) => x.k === "tr"), { timeout: 30_000 }).toBe(true);
  const tr = lines(l.dirs.userData).find((x) => x.k === "tr") as { skipped?: string; secs?: number; procs?: { l: string }[] };
  expect(tr.skipped).toBeUndefined();
  expect(tr.secs).toBeGreaterThan(0);
  expect(tr.procs?.length).toBeGreaterThan(0);

  const info = await l.page.evaluate(() => (window as unknown as { mafoldHost: Host }).mafoldHost.perfLog.info());
  expect(info).toMatchObject({ on: true, days: 1 });
  expect(info!.bytes).toBeGreaterThan(0);

  // Remembered: the next launch logs from the start, before the page asks.
  const userData = l.dirs.userData;
  await l.app.close();
  l = await launch(origins.web, origins.api, { MAFOLD_DESKTOP_USER_DATA: userData });
  await expect.poll(() => lines(userData).filter((x) => x.k === "e" && x.ev === "on").length, { timeout: 15_000 }).toBe(2);

  // Off: it says so, and stops.
  await l.page.evaluate(() => (window as unknown as { mafoldHost: Host }).mafoldHost.perfLog.set(false));
  await expect.poll(() => lines(userData).at(-1)?.ev, { timeout: 5_000 }).toBe("off");
  const n = lines(userData).length;
  await l.page.waitForTimeout(2500);
  expect(lines(userData).length).toBe(n);
  expect(await l.page.evaluate(() => (window as unknown as { mafoldHost: Host }).mafoldHost.perfLog.info())).toMatchObject({ on: false });
});
