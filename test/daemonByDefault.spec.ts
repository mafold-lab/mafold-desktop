// The app links the computer it is on by itself (cap `daemon-default`): no
// dialog, and never for somebody who turned it off here.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const cli = vi.hoisted(() => ({ status: null as object | null, spawned: [] as string[][] }));
vi.mock("../src/main/daemon/cli", () => ({
  canonicalExe: (p: { exe: string }) => p.exe,
  ensureInstalled: async () => {},
  runCli: async (_p: unknown, _e: unknown, args: string[]) => ({ code: 0, stdout: args[0] === "status" ? `${JSON.stringify(cli.status)}\n` : "", stderr: "" }),
  spawnCli: (_p: unknown, _e: unknown, args: string[]) => {
    cli.spawned.push(args);
    throw new Error("started");
  },
}));

import { KeptOff } from "../src/main/daemon/keptOff";
import { DaemonManager } from "../src/main/daemon/manager";

let dir = "";
let exe = "";
let asked = 0;
let answer = true;
const status = (running: boolean, accounts: string[], canonical = exe) => ({
  version: "0.9.226",
  supervisor: { running, registered_exe_canonical: canonical },
  accounts,
  daemons: [],
  harnesses: [],
  issues: [],
});
const kept = () => new KeptOff(join(dir, "bots-off.json"));
const manager = (keptOff = kept()) =>
  new DaemonManager({
    paths: { home: dir, exe, bundled: null },
    env: async () => ({}),
    confirm: async () => {
      asked++;
      return answer;
    },
    keptOff,
    emit: () => {},
    openExternal: () => true,
    emitLogs: () => {},
    saveAs: async () => null,
  });
/** What `enable` said, and whether it got as far as starting the cli. */
const enable = async (m: DaemonManager, byDefault?: boolean) => {
  const r = await m.enable("alice", byDefault).catch((e: Error) => ({ threw: e.message }));
  return { r, started: cli.spawned.length > 0 };
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mafold-desktop-default-"));
  exe = join(dir, "mafold");
  writeFileSync(exe, "");
  cli.spawned = [];
  cli.status = status(false, []);
  asked = 0;
  answer = true;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("a computer nobody set up: starts, and asks nothing", async () => {
  expect((await enable(manager(), true)).started).toBe(true);
  expect(asked).toBe(0);
});
it("pressed by hand, it still asks", async () => {
  answer = false;
  expect(await enable(manager())).toEqual({ r: { error: "cancelled" }, started: false });
  expect(asked).toBe(1);
});
it("somebody who turned it off here is left alone, also after a restart of the app", async () => {
  kept().set("Alice", true);
  expect(await enable(manager(kept()), true)).toEqual({ r: { error: "cancelled" }, started: false });
});
it("signed in here with the bots stopped: stopped on purpose", async () => {
  cli.status = status(false, ["alice"]);
  expect(await enable(manager(), true)).toEqual({ r: { error: "cancelled" }, started: false });
});
it("turning it on by hand takes the no back", async () => {
  const k = kept();
  k.set("alice", true);
  await enable(manager(k));
  expect(kept().has("alice")).toBe(false);
});
it("linked and running already: said so, nothing started again", async () => {
  cli.status = status(true, ["Alice"]);
  expect(await enable(manager(), true)).toEqual({ r: { ready: true }, started: false });
});
