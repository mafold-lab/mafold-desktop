// Two kinds of new version, one "restart to update" (src/main/updater.ts): a
// `desktop.js@` revision the loader staged, and a whole app electron-updater
// downloaded. The whole app wins, whichever came first: it holds newer
// JavaScript, and its start drops the revision.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, expect, it, vi } from "vitest";

import { lend } from "../src/loader/handle";
import { PRODUCTION } from "../src/main/config";
import type { Shell } from "../src/main/shell";
import { initUpdater } from "../src/main/updater";

const h = vi.hoisted(() => ({ did: [] as string[], events: {} as Record<string, ((info?: unknown) => void)[]>, dir: "" }));

vi.mock("electron", () => ({
  app: { isPackaged: true, getPath: () => h.dir, getVersion: () => "0.1.47", relaunch: () => h.did.push("relaunch"), quit: () => h.did.push("quit") },
}));
vi.mock("electron-updater", () => ({
  autoUpdater: {
    setFeedURL: () => {},
    on: (name: string, fn: () => void) => (h.events[name] ??= []).push(fn),
    checkForUpdates: () => Promise.resolve(null),
    quitAndInstall: () => h.did.push("quitAndInstall"),
  },
}));
vi.mock("../src/main/notify", () => ({ notifyUpdateReady: () => {} }));

let stage: (rev: number) => void;
const whole = (version: string) => h.events["update-downloaded"].forEach((fn) => fn({ version }));
const start = () => {
  let staged: number | null = null;
  const fns: ((rev: number) => void)[] = [];
  stage = (rev) => ((staged = rev), fns.forEach((fn) => fn(rev)));
  lend({ rev: 0, started: () => {}, check: async () => {}, staged: () => staged, onStaged: (fn) => void fns.push(fn) });
  const shell = { version: "0.1.47", cfg: { ...PRODUCTION, test: null }, emit: () => {}, onSubscribe: () => {}, isSubscribed: () => false, changed: () => {}, window: null } as unknown as Shell;
  vi.useFakeTimers();
  try {
    return initUpdater(shell, "macos");
  } finally {
    vi.useRealTimers();
  }
};
beforeEach(() => {
  h.did = [];
  h.events = {};
  h.dir = mkdtempSync(join(tmpdir(), "mafold-updater-js-"));
});

it("a revision alone: offered by its number, and the restart is a plain one", () => {
  const u = start();
  expect(u.install()).toBe(false);
  stage(3);
  expect(u.state()).toMatchObject({ phase: "ready", next: "0.1.47.3" });
  expect(u.install()).toBe(true);
  expect(h.did).toEqual(["relaunch", "quit"]);
});

it.each([
  ["after a revision", () => (stage(3), whole("0.1.48"))],
  ["before one", () => (whole("0.1.48"), stage(3))],
])("a whole version that came %s is what the restart installs", (_, come) => {
  const u = start();
  come();
  expect(u.state()).toMatchObject({ phase: "ready", next: "0.1.48" });
  u.install();
  expect(h.did).toEqual(["quitAndInstall"]);
});
