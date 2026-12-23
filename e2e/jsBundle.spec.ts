// The shell's JavaScript by itself (`desktop.js@<n>`, src/loader), end to end in
// a real shell: the main process and the preloads this tree builds, signed as a
// revision, served as the api serves one, fetched, and run at the next start —
// and what a revision that doesn't come up leaves the person with.

import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { abi } from "../js-abi.json";
import { version as HERE } from "../package.json";
import { MAIN, signedMessage } from "../src/loader/bundle";
import { launch, startOrigins, type Launched, type Origins } from "./fixtures";

type HostUpdate = { current: string; phase: string; next?: string; updatedFrom?: string };
type Host = { version: string; update: { state(): Promise<HostUpdate>; check(): Promise<HostUpdate>; install(): Promise<boolean> } };

const root = join(__dirname, "..");
const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const KEY = { MAFOLD_DESKTOP_TEST_JS_KEY: publicKey.export({ format: "der", type: "spki" }).toString("base64") };

/** This tree's JavaScript as revision `rev`, its main process changed by `edit`. */
function pack(rev: number, edit: (main: string) => string = (m) => m): Buffer {
  const files: Record<string, string> = {};
  for (const dir of ["dist/main", "dist/preload", "static"]) for (const f of readdirSync(join(root, dir))) files[`${dir}/${f}`] = readFileSync(join(root, dir, f), "utf8");
  files[MAIN] = edit(files[MAIN]);
  files["dist/preload/index.js"] += `\nrequire("electron").contextBridge.exposeInMainWorld("__preload", ${rev});`;
  const body = Buffer.from(JSON.stringify({ files }));
  const sig = sign("sha256", signedMessage(abi, rev, HERE, body), privateKey).toString("base64");
  return Buffer.concat([body, Buffer.from(`\n//# mafold-ota v1 built_for=${HERE} sig=${sig}\n`)]);
}

let origins: Origins;
let api: Server;
let base = "";
/** The live revision. */
let live: { rev: number; raw: Buffer } | null = null;
let l: Launched | null = null;

test.beforeAll(async () => {
  origins = await startOrigins();
  api = createServer((req, res) => {
    let text = "";
    req.on("data", (d) => (text += d));
    req.on("end", () => {
      if (req.url === "/api/appBundleCheck") {
        const have = (JSON.parse(text) as { js_rev: number }).js_rev;
        const result = live && live.rev > have ? { available: true, js_rev: live.rev, size: live.raw.length, sha256: createHash("sha256").update(live.raw).digest("hex") } : { available: false };
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, result }));
      } else if (req.url?.startsWith("/api/appBundleDownload")) res.writeHead(200).end(live!.raw);
      else res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
});
test.afterAll(async () => {
  api.close();
  await origins.close();
});
test.afterEach(async () => {
  await l?.app.close();
  l = null;
  live = null;
});

const profile = () => mkdtempSync(join(tmpdir(), "mafold-js-e2e-"));
const open = async (userData: string) => {
  l = await launch(origins.web, base, { ...KEY, MAFOLD_DESKTOP_USER_DATA: userData });
  await l.page.waitForSelector("#h");
  return l.page;
};
const version = () => l!.page.evaluate(() => (window as unknown as { mafoldHost: Host }).mafoldHost.version);
const check = () => l!.page.evaluate(() => (window as unknown as { mafoldHost: Host }).mafoldHost.update.check());
const close = async () => {
  await l!.app.close();
  l = null;
};
const state = (userData: string) => JSON.parse(readFileSync(join(userData, "js", "state.json"), "utf8")) as { revs: { rev: number; tries: number }[]; bad: number[] };
/** Bring `rev` down in a shell, and leave. */
async function take(userData: string, rev: number, raw = pack(rev)): Promise<void> {
  live = { rev, raw };
  await open(userData);
  expect(await check()).toMatchObject({ phase: "ready", next: `${HERE}.${rev}` });
  await close();
}

/** A start that ends by itself: what it left in the external log. */
async function dies(userData: string): Promise<string> {
  const externalLog = join(userData, "external.log");
  const p = spawn((await import("electron")).default as unknown as string, [root, ...(process.platform === "linux" ? ["--no-sandbox"] : [])], {
    env: { ...process.env, ...KEY, MAFOLD_DESKTOP_WEB: origins.web, MAFOLD_DESKTOP_API: base, MAFOLD_DESKTOP_USER_DATA: userData, MAFOLD_DESKTOP_EXTERNAL_LOG: externalLog, MAFOLD_DESKTOP_MAFOLD_HOME: join(userData, "home") },
    stdio: "ignore",
  });
  const code = await new Promise<number | null>((done) => {
    const late = setTimeout(() => p.kill("SIGKILL"), 20_000);
    p.on("exit", (c) => (clearTimeout(late), done(c)));
  });
  expect(code).toBe(0);
  return existsSync(externalLog) ? readFileSync(externalLog, "utf8") : "";
}

test("a revision comes down behind the page, the next start runs it, preloads and all", async () => {
  const dir = profile();
  live = { rev: 3, raw: pack(3, (m) => m.replace(/^/, "globalThis.__rev = 3;\n")) };
  await open(dir);
  expect(await version()).toBe(HERE);
  expect(await check()).toMatchObject({ current: HERE, phase: "ready", next: `${HERE}.3` });
  // The restart the page offers goes ahead (under e2e, written down).
  expect(await l!.page.evaluate(() => (window as unknown as { mafoldHost: Host }).mafoldHost.update.install())).not.toBe(false);
  await expect.poll(() => l!.external()).toContain("update\tinstall");
  await close();

  await open(dir);
  expect(await version()).toBe(`${HERE}.3`);
  expect(await l!.app.evaluate(() => (globalThis as { __rev?: number }).__rev)).toBe(3);
  expect(await l!.page.evaluate(() => (window as unknown as { __preload?: number }).__preload)).toBe(3); // its own preload
  expect(await check()).toMatchObject({ current: `${HERE}.3`, phase: "idle", updatedFrom: HERE });
  await close();
  expect(state(dir)).toEqual({ binary: HERE, revs: [{ rev: 3, tries: 0 }], bad: [] });
});

for (const [how, edit] of [
  ["throws as it loads", () => "throw new Error('broken');"],
  ["throws once Electron is ready", (m: string) => m.replace(/\.whenReady\(\)\.then\(\(\) => \{/, "$& throw new Error('broken');")],
] as const) {
  test(`a revision that ${how}: Mafold starts again on the one before, and never takes it back`, async () => {
    const dir = profile();
    await take(dir, 3);
    const bad = pack(4, edit);
    expect(bad.equals(pack(4))).toBe(false);
    await take(dir, 4, bad);
    expect(await dies(dir)).toBe("js\trestart\n");
    await open(dir);
    expect(await version()).toBe(`${HERE}.3`);
    expect(await check()).toMatchObject({ phase: "idle" }); // 4 is still the live one
    expect(state(dir).bad).toEqual([4]);
  });
}

test("a file somebody changed on disk is not run", async () => {
  const dir = profile();
  await take(dir, 3);
  const file = join(dir, "js", "3.js");
  writeFileSync(file, readFileSync(file, "utf8").replace("Mafold", "Mafo1d"));
  live = null;
  await open(dir);
  expect(await version()).toBe(HERE);
  expect(state(dir)).toMatchObject({ revs: [], bad: [3] });
});
