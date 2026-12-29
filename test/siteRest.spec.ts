// siteRest.ts without Electron: a stand-in tab, and what the shell asked of
// its freeze. That a still page really stops is e2e/siteFreeze.spec.ts.

import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Shell } from "../src/main/shell";

const h = vi.hoisted(() => ({ tabs: new Map<number, unknown>() }));
vi.mock("../src/main/sites", () => ({ pageSite: (_s: unknown, tab: number) => h.tabs.get(tab) ?? null }));

import { gaveMedia } from "../src/main/siteCalls";
import type { SiteFreezes } from "../src/main/siteFreeze";
import { REST_MS, SiteRests } from "../src/main/siteRest";

class Tab extends EventEmitter {
  loud = false;
  gone = false;
  isDestroyed = () => this.gone;
  isCurrentlyAudible = () => this.loud;
  inspected = false;
  isDevToolsOpened = () => this.inspected;
  sound(on: boolean) {
    this.loud = on;
    this.emit("audio-state-changed", { audible: on });
  }
}

const asked: string[] = [];
const freezes = {
  set: (tab: number, on: boolean, why: string) => {
    asked.push(`${tab} ${on ? "still" : "runs"} ${why}`);
    return Promise.resolve(true);
  },
} as unknown as SiteFreezes;

let held: unknown = null;
const shell = { browserRuns: { holds: (c: unknown) => c === held } } as unknown as Shell;
let tab: Tab;
let rests: SiteRests;

beforeEach(() => {
  vi.useFakeTimers();
  asked.length = 0;
  held = null;
  tab = new Tab();
  h.tabs.clear();
  h.tabs.set(7, tab);
  rests = new SiteRests(shell, freezes);
});
afterEach(() => vi.useRealTimers());

describe("a tab nobody looks at", () => {
  it("goes still after five minutes, once, and runs when it is seen", async () => {
    expect(REST_MS).toBe(300_000);
    expect(await rests.set(7, true)).toBe(true);
    vi.advanceTimersByTime(REST_MS - 1);
    expect(asked).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(asked).toEqual(["7 still unseen"]);
    vi.advanceTimersByTime(REST_MS * 3);
    expect(asked).toHaveLength(1);
    await rests.set(7, false);
    expect(asked).toEqual(["7 still unseen", "7 runs unseen"]);
  });

  it("seen before that, it never went still; asked again, the wait isn't longer", async () => {
    await rests.set(7, true);
    vi.advanceTimersByTime(REST_MS - 10);
    await rests.set(7, false);
    vi.advanceTimersByTime(REST_MS * 2);
    expect(asked).not.toContain("7 still unseen");

    await rests.set(7, true);
    vi.advanceTimersByTime(REST_MS - 10);
    await rests.set(7, true);
    vi.advanceTimersByTime(10);
    expect(asked).toContain("7 still unseen");
  });

  it("plays on, through the gap between two songs, and rests five minutes after the last", async () => {
    tab.loud = true;
    await rests.set(7, true);
    vi.advanceTimersByTime(REST_MS * 4 - 1);
    tab.sound(false);
    vi.advanceTimersByTime(3000);
    tab.sound(true);
    vi.advanceTimersByTime(REST_MS * 2);
    expect(asked).toEqual([]);
    tab.sound(false);
    vi.advanceTimersByTime(REST_MS - 1);
    expect(asked).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(asked).toEqual(["7 still unseen"]);
  });

  it("a page given the microphone or camera keeps going until the tab goes elsewhere", async () => {
    gaveMedia(tab as unknown as WebContents);
    await rests.set(7, true);
    vi.advanceTimersByTime(REST_MS * 5);
    expect(asked).toEqual([]);
    tab.emit("did-navigate");
    vi.advanceTimersByTime(REST_MS);
    expect(asked).toEqual(["7 still unseen"]);
  });

  it("an agent's tab keeps going while its run has it", async () => {
    held = tab;
    await rests.set(7, true);
    vi.advanceTimersByTime(REST_MS * 5);
    expect(asked).toEqual([]);
    held = null;
    vi.advanceTimersByTime(REST_MS);
    expect(asked).toEqual(["7 still unseen"]);
  });

  it("a tab whose DevTools are open keeps going until they close", async () => {
    tab.inspected = true;
    await rests.set(7, true);
    vi.advanceTimersByTime(REST_MS * 5);
    expect(asked).toEqual([]);
    tab.inspected = false;
    vi.advanceTimersByTime(REST_MS);
    expect(asked).toEqual(["7 still unseen"]);
  });

  it("a tab that closes is forgotten, and another page's tab is no", async () => {
    await rests.set(7, true);
    tab.gone = true;
    tab.emit("destroyed");
    vi.advanceTimersByTime(REST_MS * 2);
    expect(asked).toEqual([]);
    expect(tab.listenerCount("audio-state-changed")).toBe(0);
    expect(await rests.set(8, true)).toBe(false);
  });
});
