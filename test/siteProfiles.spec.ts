// Mafold's own browser profiles (cap `site-profiles`, ops 12-02): the store of
// profiles, their imports and pins (browserProfiles/profiles.ts), what the page
// may say about them (validate.ts), and the rule an import taken out goes by
// (sync.ts `planSync` with nothing left in the browser).

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/main/log", () => ({ log: () => {} }));

import { importKey, MAX_PROFILE_NAME, MAX_PROFILES, profileName, SiteProfileStore } from "../src/main/browserProfiles/profiles";
import { copiesOf, planSync, type HeldCookie } from "../src/main/browserProfiles/sync";
import type { BrowserCookie } from "../src/main/browserProfiles/cookies";
import { readProfileName, readProfilePins, readSiteProfileId, readSiteSignIn } from "../src/main/validate";
import { DEFAULT_PROFILE, MAX_PROFILE_PINS, PROFILE_PARTITION_PREFIX, SITE_PARTITION, sessionOfProfile } from "../src/shared/desktopHost.generated";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "site-profiles-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Ids in order: p-00000001, p-00000002, … */
const ids = () => {
  let n = 0;
  return () => `p-${String(++n).padStart(8, "0")}`;
};

describe("the profiles", () => {
  it("always has the default, first, with no name of its own", () => {
    const s = new SiteProfileStore(join(dir, "none.json"));
    expect(s.list()).toEqual([{ id: DEFAULT_PROFILE, name: "", pins: [] }]);
    expect(s.made()).toEqual([]);
  });

  it("makes, renames and deletes profiles, and keeps them across a restart", () => {
    const file = join(dir, "site-profiles.json");
    const a = new SiteProfileStore(file, ids());
    expect(a.create("  Work \n stuff ")).toEqual({ id: "p-00000001", name: "Work stuff", pins: [] });
    expect(a.create("Home")?.id).toBe("p-00000002");
    expect(a.rename("p-00000002", "Family")).toBe(true);
    expect(a.remove("p-00000001")).toBe(true);
    const b = new SiteProfileStore(file);
    expect(b.list().map((p) => [p.id, p.name])).toEqual([
      [DEFAULT_PROFILE, ""],
      ["p-00000002", "Family"],
    ]);
  });

  it("keeps an agent's own profile that agent's, renamed or not, across a restart", () => {
    const file = join(dir, "site-profiles.json");
    const a = new SiteProfileStore(file, ids());
    expect(a.ofAgent("ops:scout")).toBeUndefined();
    const own = a.create("scout", "ops:scout")!;
    a.create("scout"); // the person's, of the same name
    expect(a.rename(own.id, "Research")).toBe(true);
    const b = new SiteProfileStore(file);
    expect(b.ofAgent("ops:scout")).toMatchObject({ id: own.id, name: "Research" });
    expect(b.ofAgent("ada:scout")).toBeUndefined();
    b.remove(own.id);
    expect(b.ofAgent("ops:scout")).toBeUndefined();
  });

  it("never renames or deletes the default, nor takes an empty name", () => {
    const s = new SiteProfileStore(join(dir, "f.json"), ids());
    expect(s.rename(DEFAULT_PROFILE, "Mine")).toBe(false);
    expect(s.remove(DEFAULT_PROFILE)).toBe(false);
    expect(s.create("   ")).toBeNull();
    expect(s.rename("p-00000009", "x")).toBe(false);
    expect(profileName("x".repeat(100))).toHaveLength(MAX_PROFILE_NAME);
  });

  it("makes at most so many", () => {
    const s = new SiteProfileStore(join(dir, "f.json"), ids());
    for (let i = 0; i < MAX_PROFILES; i++) expect(s.create(`P${i}`)).not.toBeNull();
    expect(s.create("one more")).toBeNull();
  });

  it("keeps each profile's pins, in order, until they change", () => {
    const file = join(dir, "f.json");
    const a = new SiteProfileStore(file, ids());
    const work = a.create("Work")!.id;
    expect(a.setPins(DEFAULT_PROFILE, [{ url: "https://github.com/", title: "GitHub" }, { url: "https://mail.google.com/", title: "Gmail" }])).toBe(true);
    expect(a.setPins(work, [{ url: "https://linear.app/", title: "Linear" }])).toBe(true);
    expect(a.setPins("p-0000000f", [])).toBe(false);
    const b = new SiteProfileStore(file);
    expect(b.get(DEFAULT_PROFILE)?.pins.map((p) => p.title)).toEqual(["GitHub", "Gmail"]);
    expect(b.get(work)?.pins).toEqual([{ url: "https://linear.app/", title: "Linear" }]);
  });

  it("keeps a profile's imports, and drops them with it", () => {
    const file = join(dir, "f.json");
    const a = new SiteProfileStore(file, ids());
    const work = a.create("Work")!.id;
    a.setImport(DEFAULT_PROFILE, "chrome:Default", { imported_at: 1, imported_sites: 12, synced_at: 5 });
    a.setImport(work, "chrome:Default", { imported_at: 2, imported_sites: 3, sites: ["github.com"] });
    a.setImport(work, "safari:default", { imported_at: 3, imported_sites: 4 });
    a.setImport("p-0000000f", "safari:default", { imported_at: 3, imported_sites: 4 });
    expect(new SiteProfileStore(file).importsOf(work).map((i) => i.source)).toEqual(["chrome:Default", "safari:default"]);
    a.deleteImport(work, "safari:default");
    a.remove(work);
    const b = new SiteProfileStore(file);
    expect(b.allImports()).toEqual([{ profile: DEFAULT_PROFILE, source: "chrome:Default", imported_at: 1, imported_sites: 12, synced_at: 5 }]);
  });

  it("remembers the old sessions were merged", () => {
    const file = join(dir, "f.json");
    const a = new SiteProfileStore(file);
    expect(a.merged).toBe(false);
    a.markMerged();
    expect(new SiteProfileStore(file).merged).toBe(true);
  });

  it("reads past what it doesn't know", () => {
    const file = join(dir, "f.json");
    writeFileSync(
      file,
      JSON.stringify({
        profiles: [
          { id: "p-0000000a", name: "Work", pins: [{ url: "https://a.com/", title: "A" }, { url: 3 }] },
          { id: "../etc", name: "x" },
          { id: "p-0000000a", name: "again" },
          { id: DEFAULT_PROFILE, name: "ignored", pins: "no" },
        ],
        imports: [{ profile: "p-0000000b", source: "chrome:Default", imported_at: 1, imported_sites: 1 }, { profile: "p-0000000a" }],
      }),
    );
    const s = new SiteProfileStore(file);
    expect(s.list()).toEqual([
      { id: DEFAULT_PROFILE, name: "", pins: [] },
      { id: "p-0000000a", name: "Work", pins: [{ url: "https://a.com/", title: "A" }] },
    ]);
    expect(s.allImports()).toEqual([]);
    writeFileSync(file, "[1,2]");
    expect(new SiteProfileStore(file).list()).toEqual([{ id: DEFAULT_PROFILE, name: "", pins: [] }]);
  });

  it("keys an import by profile and browser profile", () => {
    expect(importKey(DEFAULT_PROFILE, "chrome:Profile 1")).toBe("default>chrome:Profile 1");
  });
});

describe("where a profile's logins live", () => {
  it("is the sites' own session for the default, one of its own otherwise", () => {
    expect(sessionOfProfile(DEFAULT_PROFILE)).toBe(SITE_PARTITION);
    expect(sessionOfProfile("p-0123abcd")).toBe(`${PROFILE_PARTITION_PREFIX}p-0123abcd`);
  });
});

describe("taking an import out", () => {
  const c = (host: string, name: string, value: string): BrowserCookie => ({ host, name, value, path: "/", secure: true, httpOnly: true, sameSite: "lax" });
  const held = (b: BrowserCookie, value = b.value): HeldCookie => ({ domain: b.host, hostOnly: !b.host.startsWith("."), name: b.name, path: b.path, value, secure: b.secure });

  it("takes only what came from it and is still as it came", () => {
    const gh = c("github.com", "user_session", "s1");
    const x = c(".x.com", "auth", "a1");
    const own = c("linear.app", "session", "mine");
    const last = copiesOf([gh, x]);
    // x.com was signed in to again here since: that one is the profile's own.
    const out = planSync([], [held(gh), held(x, "a2"), held(own)], last).remove;
    expect(out.map((h) => h.name)).toEqual(["user_session"]);
  });
});

describe("what the page may say", () => {
  it("names a profile only as the default or one made here", () => {
    for (const id of [DEFAULT_PROFILE, "p-0123abcd"]) expect(readSiteProfileId(id), id).toBe(id);
    for (const id of ["p-0123ABCD", "p-123", "chrome:Default", "../x", "", null, 3]) expect(readSiteProfileId(id), String(id)).toBeNull();
  });

  it("takes a name as a string of some sense", () => {
    expect(readProfileName("Work")).toBe("Work");
    expect(readProfileName("x".repeat(401))).toBeNull();
    expect(readProfileName(3)).toBeNull();
  });

  it("takes pins as web links with titles, so many at most", () => {
    expect(readProfilePins([{ url: "https://github.com", title: "GitHub" }])).toEqual([{ url: "https://github.com/", title: "GitHub" }]);
    expect(readProfilePins([])).toEqual([]);
    expect(readProfilePins([{ url: "file:///etc/passwd", title: "x" }])).toBeNull();
    expect(readProfilePins([{ url: "javascript:alert(1)", title: "x" }])).toBeNull();
    expect(readProfilePins([{ url: "https://a.com", title: 3 }])).toBeNull();
    expect(readProfilePins("no")).toBeNull();
    expect(readProfilePins(Array.from({ length: MAX_PROFILE_PINS + 1 }, () => ({ url: "https://a.com", title: "a" })))).toBeNull();
    expect(readProfilePins([{ url: "https://a.com", title: "t".repeat(1000) }])?.[0].title).toHaveLength(300);
  });

  it("leaves profiles of either kind out of Sign in with Mafold", () => {
    expect(readSiteSignIn({ lend: null, skipProfiles: [DEFAULT_PROFILE, "p-0123abcd", "chrome:Default"] })?.skipProfiles).toEqual([DEFAULT_PROFILE, "p-0123abcd", "chrome:Default"]);
    expect(readSiteSignIn({ lend: null, skipProfiles: ["p-nope"] })).toBeNull();
  });
});
