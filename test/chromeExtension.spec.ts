// Chrome's sign-ins through the extension (browserProfiles/extension/): what is
// let in from it, and where Chrome and the extension are found.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { chromeExe, EXTENSION_ID, extensionIn } from "../src/main/browserProfiles/extension/install";
import { frame, FrameReader, MAX_FRAME, readSaid, readWireCookie } from "../src/main/browserProfiles/extension/wire";

const said = (m: unknown) => readSaid(Buffer.from(JSON.stringify(m)));
const install = "0f0e0d0c-0b0a-4908-8706-050403020100";
const cookie = { name: "sid", value: "v", domain: ".github.com", path: "/", secure: true, httpOnly: true, sameSite: "lax", hostOnly: false, expirationDate: 1900000000.7 };

describe("the frames", () => {
  it("come back whole, however they were cut", () => {
    const bytes = Buffer.concat([frame({ type: "none" }), frame({ type: "ok", sites: ["ü.example"] })]);
    for (const step of [1, 3, 7, bytes.length]) {
      const r = new FrameReader();
      const out: string[] = [];
      for (let i = 0; i < bytes.length; i += step) out.push(...r.push(bytes.subarray(i, i + step))!.map((b) => b.toString("utf8")));
      expect(out.map((x) => JSON.parse(x) as unknown)).toEqual([{ type: "none" }, { type: "ok", sites: ["ü.example"] }]);
    }
  });
  it("too long is refused before it is read", () => {
    const head = Buffer.alloc(4);
    head.writeUInt32LE(MAX_FRAME + 1);
    expect(new FrameReader().push(head)).toBeNull();
  });
});

describe("what the extension says", () => {
  it("a hello names its install and why", () => {
    expect(said({ type: "hello", v: 2, why: "page", install, nonce: "n", version: "0.2.0" })).toEqual({ type: "hello", why: "page", install, nonce: "n" });
    expect(said({ type: "hello", v: 1, why: "page", install })).toBeNull();
    expect(said({ type: "hello", v: 2, why: "else", install })).toBeNull();
    expect(said({ type: "hello", v: 2, why: "sync", install: "__proto__" })).toBeNull();
    expect(readSaid(Buffer.from("{"))).toBeNull();
    expect(said(null)).toBeNull();
  });
  it("a cookie comes down to what the Mac's import makes of one", () => {
    expect(readWireCookie(cookie)).toEqual({ host: ".github.com", name: "sid", value: "v", path: "/", secure: true, httpOnly: true, sameSite: "lax", expires: 1900000000 });
    const { expirationDate: _e, ...session } = cookie;
    expect(readWireCookie({ ...session, domain: "github.com", hostOnly: true, sameSite: "odd" })).toEqual({ host: "github.com", name: "sid", value: "v", path: "/", secure: true, httpOnly: true, sameSite: "unspecified" });
  });
  it("one that isn't a cookie costs only itself", () => {
    expect(said({ type: "cookies", cookies: [cookie, null, { ...cookie, domain: "a/b" }, { ...cookie, value: 3 }, { ...cookie, domain: "" }] })).toMatchObject({ cookies: [{ name: "sid" }] });
  });
});

describe("Chrome on this computer", () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "chrome-ext-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("its program: for everybody, or for one account", () => {
    const env = { PROGRAMFILES: "/pf", LOCALAPPDATA: "/local" };
    const at = (root: string) => join(root, "Google", "Chrome", "Application", "chrome.exe");
    expect(chromeExe(env, () => true)).toBe(at("/pf"));
    expect(chromeExe(env, (p) => p === at("/local"))).toBe(at("/local"));
    expect(chromeExe(env, () => false)).toBeNull();
  });
  it("the extension counts as there only while it is on", () => {
    const put = (e: unknown, file = "Secure Preferences") => writeFileSync(join(dir, file), JSON.stringify({ extensions: { settings: { [EXTENSION_ID]: e } } }));
    expect(extensionIn(dir)).toBeNull();
    writeFileSync(join(dir, "Preferences"), "{half");
    expect(extensionIn(dir)).toBeNull();
    put({ state: 1 });
    expect(extensionIn(dir)).toBe(EXTENSION_ID);
    put({ disable_reasons: [1] });
    expect(extensionIn(dir)).toBeNull();
    put({ disable_reasons: [] }, "Preferences");
    expect(extensionIn(dir)).toBe(EXTENSION_ID);
  });
  it("the id is the one the manifest's key gives", async () => {
    const { key } = JSON.parse(readFileSync(join(__dirname, "..", "browser-ext", "manifest.json"), "utf8")) as { key: string };
    const { createHash } = await import("node:crypto");
    const hex = createHash("sha256").update(Buffer.from(key, "base64")).digest("hex").slice(0, 32);
    expect([...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("")).toBe(EXTENSION_ID);
  });
});
