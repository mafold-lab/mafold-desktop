// The passwords Mafold's browser keeps (cap `site-logins`, ops 12-22) without
// Electron: which page one may go in, the sealed file, one account from here
// and from Chrome, and Chrome's own databases read as Chrome on macOS writes
// them (built here with node:sqlite). Never tried on a real Chrome by a test.

import { createCipheriv } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const said = vi.hoisted(() => [] as unknown[]);
vi.mock("../src/main/log", () => ({ log: (...a: unknown[]) => said.push(a) }));

import { chromeKey } from "../src/main/browserProfiles/cookies";
import { loginsWritten, readChromeLogins } from "../src/main/browserProfiles/chromeLogins";
import { matches, originOfLogin, siteName } from "../src/main/siteLogins/match";
import { loginId, LoginStore, type Login, type Sealer } from "../src/main/siteLogins/store";
import { capsFor } from "../src/main/chrome";

let dir: string;
let now = 1000;
let can = true;
/** Not a seal: enough to show what is on disk isn't the text. */
const sealer: Sealer = {
  ready: () => can,
  seal: (t) => Buffer.from(Buffer.from(t).map((b) => b ^ 0x5a)),
  open: (b) => {
    const t = Buffer.from(b.map((x) => x ^ 0x5a)).toString();
    if (!t.startsWith("{")) throw new Error(`can't open ${t}`);
    return t;
  },
};
const store = () => new LoginStore(join(dir, "site-logins"), sealer, () => now);
const login = (origin: string, user: string, pass: string, modified = 500): Login => ({ origin, user, pass, modified, used: 0 });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "site-logins-"));
  now = 1000;
  can = true;
  said.length = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("which page one goes in", () => {
  it("the same host, with www or without, at the same port", () => {
    expect(matches("https://github.com", "https://github.com/login?x=1")).toBe(true);
    expect(matches("https://www.github.com", "https://github.com/login")).toBe(true);
    expect(matches("http://localhost:3000", "http://localhost:3000/")).toBe(true);
    expect(matches("http://localhost:3000", "http://localhost:4000/")).toBe(false);
  });
  it("never another host, a sibling and a look-alike among them", () => {
    for (const page of ["https://gist.github.com/", "https://github.com.evil.io/", "https://evilgithub.com/", "https://evil.io/github.com", "https://github.com@evil.io/"]) expect(matches("https://github.com", page)).toBe(false);
    expect(matches("https://a.github.io", "https://b.github.io/")).toBe(false);
  });
  it("never down to http; up to https is fine", () => {
    expect(matches("https://github.com", "http://github.com/")).toBe(false);
    expect(matches("http://github.com", "https://github.com/")).toBe(true);
    expect(matches("https://github.com", "file:///github.com")).toBe(false);
    expect(originOfLogin("android://hash@com.app/")).toBeNull();
    expect(siteName("https://www.github.com")).toBe("github.com");
  });
});

describe("what is kept", () => {
  it("is sealed, one file a profile, and there after a restart", () => {
    const s = store();
    expect(s.save("default", "https://a.com", "me", "hunter2")).toBe(true);
    expect(readFileSync(join(dir, "site-logins", "default")).includes("hunter2")).toBe(false);
    const again = store();
    expect(again.forPage("default", "https://a.com/x").map((l) => [l.user, l.pass, l.from])).toEqual([["me", "hunter2", "mafold"]]);
    expect(again.all("p-00000001")).toEqual([]);
    expect(JSON.stringify(said)).not.toContain("hunter2");
  });

  it("nothing without a seal, and a file that doesn't open is left as it is", () => {
    can = false;
    expect(store().save("default", "https://a.com", "me", "x")).toBe(false);
    can = true;
    mkdirSync(join(dir, "site-logins"));
    writeFileSync(join(dir, "site-logins", "default"), "secret-but-damaged");
    const s = store();
    expect(s.all("default")).toEqual([]);
    expect(s.save("default", "https://a.com", "me", "x")).toBe(false);
    expect(readFileSync(join(dir, "site-logins", "default"), "utf8")).toBe("secret-but-damaged");
    expect(JSON.stringify(said)).not.toContain("secret");
  });

  it("the used one first; a new password in place of the old", () => {
    const s = store();
    s.save("default", "https://a.com", "one", "1");
    now = 2000;
    s.save("default", "https://a.com", "two", "2");
    expect(s.forPage("default", "https://a.com").map((l) => l.user)).toEqual(["two", "one"]);
    now = 3000;
    s.used("default", loginId({ origin: "https://a.com", user: "one" }));
    s.save("default", "https://a.com", "two", "3");
    now = 4000;
    s.used("default", loginId({ origin: "https://a.com", user: "one" }));
    expect(s.forPage("default", "https://a.com").map((l) => [l.user, l.pass])).toEqual([["one", "1"], ["two", "3"]]);
  });
});

describe("from Chrome, beside what is saved here", () => {
  it("one account once, with the newer password", () => {
    const s = store();
    s.bring("default", "chrome:Default", [login("https://a.com", "me", "chrome", 500), login("https://b.com", "me", "b")]);
    s.save("default", "https://a.com", "me", "mine");
    expect(s.all("default").map((l) => [l.origin, l.pass, l.from])).toEqual([["https://a.com", "mine", "mafold"], ["https://b.com", "b", "chrome"]]);
    s.bring("default", "chrome:Default", [login("https://a.com", "me", "changed in chrome", 9000)]);
    expect(s.all("default").map((l) => [l.origin, l.pass])).toEqual([["https://a.com", "changed in chrome"]]);
    s.unbring("default", "chrome:Default");
    expect(s.all("default").map((l) => l.pass)).toEqual(["mine"]);
  });
  it("taken out here it stays out, until Chrome has a newer password", () => {
    const s = store();
    const id = loginId({ origin: "https://a.com", user: "me" });
    s.bring("default", "chrome:Default", [login("https://a.com", "me", "old", 0)]);
    expect(s.remove("default", id)).toBe(true);
    s.bring("default", "chrome:Default", [login("https://a.com", "me", "old", 0)]);
    expect(s.all("default")).toEqual([]);
    s.bring("default", "chrome:Default", [login("https://a.com", "me", "new", 5000)]);
    expect(s.all("default").map((l) => l.pass)).toEqual(["new"]);
    // Saved again by hand: back at once.
    s.remove("default", id);
    s.save("default", "https://a.com", "me", "again");
    expect(s.all("default").map((l) => l.pass)).toEqual(["again"]);
  });
  it("goes with its profile", () => {
    const s = store();
    s.save("p-00000001", "https://a.com", "me", "x");
    s.forget("p-00000001");
    expect(s.all("p-00000001")).toEqual([]);
    expect(store().all("p-00000001")).toEqual([]);
  });
});

describe("Chrome's databases", () => {
  const key = chromeKey("a password");
  const seal = (v: string, k = key) => {
    const c = createCipheriv("aes-128-cbc", k, Buffer.alloc(16, 0x20));
    return Buffer.concat([Buffer.from("v10"), c.update(v, "utf8"), c.final()]);
  };
  const at = (ms: number) => BigInt(ms + 11_644_473_600_000) * 1000n;
  const file = (name: string, rows: { url: string; user: string; pass: Buffer; never?: number; scheme?: number; modified?: number }[]) => {
    const d = new DatabaseSync(join(dir, name));
    d.exec("CREATE TABLE logins (origin_url VARCHAR NOT NULL, username_value VARCHAR, password_value BLOB, date_created INTEGER NOT NULL, blacklisted_by_user INTEGER NOT NULL, scheme INTEGER NOT NULL, date_last_used INTEGER NOT NULL DEFAULT 0, date_password_modified INTEGER NOT NULL DEFAULT 0)");
    const q = d.prepare("INSERT INTO logins VALUES (?, ?, ?, ?, ?, ?, 0, ?)");
    for (const r of rows) q.run(r.url, r.user, r.pass, at(1000), r.never ?? 0, r.scheme ?? 0, r.modified ? at(r.modified) : 0);
    d.close();
  };

  it("read with the cookies' key, from both files, the newer of two", async () => {
    file("Login Data", [
      { url: "https://github.com/login", user: "me", pass: seal("pä55"), modified: 2000 },
      { url: "https://never.com/", user: "", pass: Buffer.alloc(0), never: 1 },
      { url: "android://x@com.app/", user: "me", pass: seal("app") },
      { url: "https://basic.com/", user: "me", pass: seal("basic"), scheme: 1 },
      { url: "https://sso.com/", user: "me", pass: seal("") },
      { url: "https://other.com/", user: "me", pass: seal("other", chromeKey("another Mac")) },
    ]);
    file("Login Data For Account", [
      { url: "https://github.com/session", user: "me", pass: seal("newer"), modified: 3000 },
      { url: "https://cloud.com/", user: "me", pass: seal("cloud") },
    ]);
    const r = await readChromeLogins(dir, key);
    expect(r.logins.map((l) => [l.origin, l.user, l.pass, l.modified, l.used])).toEqual([
      ["https://github.com", "me", "newer", 3000, 0],
      ["https://cloud.com", "me", "cloud", 1000, 0],
    ]);
    expect(r.skipped).toBe(1);
    expect(loginsWritten(dir)).toBeGreaterThan(0);
  });
  it("none there is none, not a failure", async () => {
    expect(await readChromeLogins(join(dir, "nothing"), key)).toEqual({ logins: [], skipped: 0 });
    expect(loginsWritten(join(dir, "nothing"))).toBe(0);
  });
});

it("the Mac first: Windows isn't offered it", () => {
  expect(capsFor("macos")).toContain("site-logins");
  expect(capsFor("windows")).not.toContain("site-logins");
});
