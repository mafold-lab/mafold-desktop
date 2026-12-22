// A sign-in cookie with no date is given one, so a profile's logins outlive a
// restart (browserProfiles/keep.ts, ops 12-21). The restart itself is
// e2e/keepLogins.spec.ts's.

import type { Cookie, Session } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/main/log", () => ({ log: () => {} }));

import { datedCookies, KEEP_SECONDS, KEEP_SETTLE_MS, keepLogins } from "../src/main/browserProfiles/keep";

const cookie = (over: Partial<Cookie>): Cookie => ({ name: "sid", value: "v", domain: "shop.example", hostOnly: true, path: "/", secure: true, httpOnly: true, session: true, sameSite: "lax", ...over });

describe("which cookies get a date", () => {
  it("those with none, otherwise as they were", () => {
    const [d, ...rest] = datedCookies([cookie({}), cookie({ name: "dated", session: false, expirationDate: 9 })], 1000);
    expect(rest).toEqual([]);
    expect(d).toEqual({ url: "https://shop.example/", name: "sid", value: "v", path: "/", secure: true, httpOnly: true, sameSite: "lax", expirationDate: 1000 + KEEP_SECONDS });
  });
});

describe("a session kept", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function fake() {
    let changed: (e: unknown, c: Cookie, cause: string, removed: boolean) => void = () => {};
    const held: Cookie[] = [];
    const set = vi.fn(async (_d: unknown) => {});
    const flushStore = vi.fn(async () => {});
    keepLogins({ cookies: { on: (_n: string, fn: typeof changed) => (changed = fn), get: async () => [...held], set, flushStore } } as unknown as Session);
    return { held, set, flushStore, say: (c: Cookie, removed = false) => changed({}, c, "explicit", removed) };
  }

  it("dates a login once the site has settled, and writes it out", async () => {
    const f = fake();
    f.held.push(cookie({}));
    f.say(f.held[0]);
    f.say(f.held[0]);
    expect(f.set).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(KEEP_SETTLE_MS);
    expect(f.set).toHaveBeenCalledTimes(1);
    expect(f.flushStore).toHaveBeenCalledTimes(1);
  });

  it("never brings back one the site took away", async () => {
    const f = fake();
    f.say(cookie({}));
    f.say(cookie({}), true);
    await vi.advanceTimersByTimeAsync(KEEP_SETTLE_MS);
    expect(f.set).not.toHaveBeenCalled();
    expect(f.flushStore).not.toHaveBeenCalled();
  });

  it("does nothing for a dated cookie: its own write starts no other", async () => {
    const f = fake();
    f.say(cookie({ session: false, expirationDate: 9 }));
    await vi.advanceTimersByTimeAsync(KEEP_SETTLE_MS);
    expect(vi.getTimerCount()).toBe(0);
    expect(f.set).not.toHaveBeenCalled();
  });
});
