// The loader's halves that need no Electron: what counts as a bundle we may run
// (src/loader/bundle.ts), what a bad start does (state.ts), what is asked for
// (fetch.ts). The loader itself, in a real shell: e2e/jsBundle.spec.ts.

import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { MAIN, newer, openBundle, PUBLIC_KEY_B64, signedMessage } from "../src/loader/bundle";
import { fetchNewer } from "../src/loader/fetch";
import { versionWith } from "../src/loader/handle";
import { Store } from "../src/loader/state";
import { updatedFrom } from "../src/main/relaunch";

const root = join(__dirname, "..");
const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const key = publicKey.export({ format: "der", type: "spki" }).toString("base64");

const pack = (files: Record<string, unknown>, { abi = 1, rev = 3, builtFor = "0.1.47" } = {}) => {
  const body = Buffer.from(JSON.stringify({ files }));
  const sig = sign("sha256", signedMessage(abi, rev, builtFor, body), privateKey).toString("base64");
  return Buffer.concat([body, Buffer.from(`\n//# mafold-ota v1 built_for=${builtFor} sig=${sig}\n`)]);
};
const good = { [MAIN]: "1", "dist/preload/index.js": "2", "static/offline.html": "é" };
const want = { abi: 1, rev: 3, binary: "0.1.47", key };

describe("a bundle", () => {
  it("opens when we signed it for this abi, revision and binary", () => {
    expect(openBundle(pack(good), want)).toEqual({ rev: 3, builtFor: "0.1.47", files: good });
    expect(openBundle(pack(good), { ...want, binary: "0.1.46" }).rev).toBe(3); // built later: ahead of this binary
  });

  it("is refused when it isn't, or anything in it moved", () => {
    const raw = pack(good);
    const swapped = Buffer.from(raw.toString("latin1").replace('"1"', '"7"'), "latin1");
    expect(() => openBundle(swapped, want)).toThrow("signature");
    expect(() => openBundle(raw, { ...want, abi: 2 })).toThrow("signature");
    expect(() => openBundle(raw, { ...want, rev: 4 })).toThrow("signature");
    expect(() => openBundle(raw, { ...want, key: PUBLIC_KEY_B64 })).toThrow("signature");
    expect(() => openBundle(raw, { ...want, key: undefined })).toThrow("signature");
    expect(() => openBundle(raw.subarray(0, raw.lastIndexOf("\n//#")), want)).toThrow("not signed");
    expect(() => openBundle(Buffer.from(raw.toString("latin1").replace("built_for=0.1.47", "built_for=0.1.99"), "latin1"), want)).toThrow("signature");
  });

  it("is refused by a binary newer than it: the JavaScript inside is ahead", () => {
    expect(() => openBundle(pack(good), { ...want, binary: "0.1.48" })).toThrow("built for 0.1.47");
  });

  it("puts files nowhere but its own folders, and brings a main process", () => {
    for (const name of ["../x.js", "dist/main/../../x", "dist/native/windowCut.node", "/etc/x", "static/a/b", "dist/main/..", "static\\x"]) {
      expect(() => openBundle(pack({ ...good, [name]: "x" }), want), name).toThrow("holds");
    }
    expect(() => openBundle(pack({ ...good, "static/n": 3 }), want)).toThrow("holds");
    expect(() => openBundle(pack({ "static/offline.html": "" }), want)).toThrow(MAIN);
  });
});

describe("the revisions on this computer", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "mafold-js-"));

  it("two starts that don't stay up and the one before it runs, then the binary's", () => {
    const d = dir();
    const boot = () => new Store(d, "0.1.47");
    boot().add(3, Buffer.from("three"));
    let s = boot();
    expect(s.next()).toBe(3);
    s.ok(3);
    s.add(4, Buffer.from("four"));
    expect(boot().next()).toBe(4);
    expect(boot().next()).toBe(4);
    s = boot();
    expect(s.next()).toBe(3);
    expect(s.state.bad).toEqual([4]);
    expect(existsSync(s.file(4))).toBe(false);
    s.fail(3);
    expect(boot().next()).toBeNull();
  });

  it("one that stays up starts over each time", () => {
    const d = dir();
    new Store(d, "0.1.47").add(3, Buffer.from("three"));
    for (let i = 0; i < 5; i++) {
      const s = new Store(d, "0.1.47");
      expect(s.next()).toBe(3);
      s.ok(3);
    }
  });

  it("keeps the newest and the one to go back to", () => {
    const s = new Store(dir(), "0.1.47");
    for (const n of [1, 2, 3]) s.add(n, Buffer.from(String(n)));
    expect(s.state.revs.map((r) => r.rev)).toEqual([3, 2]);
    expect([1, 2, 3].map((n) => existsSync(s.file(n)))).toEqual([false, true, true]);
  });

  it("another binary finds none of them", () => {
    const d = dir();
    const s = new Store(d, "0.1.47");
    s.add(3, Buffer.from("three"));
    s.fail(9);
    const t = new Store(d, "0.1.48");
    expect(t.state).toEqual({ binary: "0.1.48", revs: [], bad: [] });
    expect(existsSync(t.file(3))).toBe(false);
  });
});

describe("asking for the next one", () => {
  const ask = { api: "https://api.test", abi: 1, binary: "0.1.47", lane: "nightly" as const, have: 2, bad: [] as number[], key };
  const serve = (raw: Buffer, said: object = {}) => {
    const asked: { url: string; body?: unknown }[] = [];
    const fetch = async (url: string, init?: RequestInit) => {
      asked.push({ url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (!url.includes("appBundleCheck")) return new Response(new Uint8Array(raw));
      return Response.json({ ok: true, result: { available: true, js_rev: 3, size: raw.length, sha256: createHash("sha256").update(raw).digest("hex"), ...said } });
    };
    return { fetch, asked };
  };

  it("names its abi, binary, lane and revision, and takes what checks out", async () => {
    const raw = pack(good);
    const s = serve(raw);
    expect(await fetchNewer(ask, s.fetch)).toEqual({ rev: 3, raw });
    expect(s.asked).toEqual([
      { url: "https://api.test/api/appBundleCheck", body: { platform: "desktop", abi: 1, js_rev: 2, binary_version: "0.1.47", channel: "nightly" } },
      { url: "https://api.test/api/appBundleDownload?platform=desktop&abi=1&binary_version=0.1.47&channel=nightly" },
    ]);
  });

  it("takes nothing it has, gave up, or can't trust", async () => {
    const raw = pack(good);
    expect(await fetchNewer({ ...ask, have: 3 }, serve(raw).fetch)).toBeNull();
    expect(await fetchNewer({ ...ask, bad: [3] }, serve(raw).fetch)).toBeNull();
    expect(await fetchNewer(ask, serve(raw, { available: false }).fetch)).toBeNull();
    await expect(fetchNewer(ask, serve(raw, { sha256: "00" }).fetch)).rejects.toThrow("damaged");
    await expect(fetchNewer(ask, serve(raw, { js_rev: 4 }).fetch)).rejects.toThrow("signature");
    await expect(fetchNewer(ask, serve(raw, { size: 1e9 }).fetch)).rejects.toThrow("bytes");
  });
});

it("a revision's version sorts between its binary and the next", () => {
  expect([versionWith("0.1.47", 0), versionWith("0.1.47", 3)]).toEqual(["0.1.47", "0.1.47.3"]);
  expect(newer("0.1.47.3", "0.1.47")).toBe(true);
  expect(newer("0.1.48", "0.1.47.3")).toBe(true);
  // «Up to date» is said once for a revision too, and not when one is given up.
  expect(updatedFrom("0.1.47", "0.1.47.3")).toBe("0.1.47");
  expect(updatedFrom("0.1.47.3", "0.1.47.12")).toBe("0.1.47.3");
  expect(updatedFrom("0.1.47.3", "0.1.48")).toBe("0.1.47.3");
  expect(updatedFrom("0.1.47.3", "0.1.47")).toBeUndefined();
});

it("the key is the phones' key", () => {
  const pem = join(root, "../mafold-rn/ota-signing-public.pem");
  if (!existsSync(pem)) return; // the public mirror has no phone app
  expect(readFileSync(pem, "utf8").replace(/-----[A-Z ]+-----|\s/g, "")).toBe(PUBLIC_KEY_B64);
});

it("js-abi.json is what this tree's binary has", () => {
  try {
    execFileSync("git", ["ls-files", "--error-unmatch", "js-abi.json"], { cwd: root, stdio: "ignore" });
  } catch {
    return; // not a checkout
  }
  expect(execFileSync(process.execPath, [join(root, "scripts/js-abi.mjs")], { encoding: "utf8" })).toContain("✓");
});
