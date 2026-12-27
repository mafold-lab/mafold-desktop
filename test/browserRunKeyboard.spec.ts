// When a run's press waits for the person's typing, and the key it hands back
// to them (src/main/browserRuns/keyboard.ts); the rest is e2e/browserRuns.
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { on: () => {} }, webContents: {} }));
vi.mock("../src/main/sites", () => ({ unsealed: (c: unknown) => c }));

import { keysSent } from "../src/main/browserRuns/plan";
import { keyAgain, waitFor } from "../src/main/browserRuns/keyboard";

describe("a press waits", () => {
  const typed = (at: number, composing = false) => ({ at, composing });
  it("not at all when nobody types", () => {
    expect(waitFor(10_000, 10_000, undefined, false)).toBe(0);
    expect(waitFor(10_000, 10_000, typed(9_000), false)).toBe(0);
  });
  it("for a pause between keys, two seconds at most", () => {
    expect(waitFor(10_000, 10_000, typed(9_950), false)).toBe(150);
    expect(waitFor(12_000, 10_000, typed(11_990), false)).toBe(0);
  });
  it("for a word being composed, ten seconds at most", () => {
    expect(waitFor(15_000, 10_000, typed(11_000), true)).toBeGreaterThan(0);
    expect(waitFor(15_000, 10_000, typed(11_000, true), false)).toBeGreaterThan(0);
    expect(waitFor(20_000, 10_000, typed(11_000), true)).toBe(0);
  });
});

describe("a key caught on its way to the agent's tab", () => {
  const key = (k: string, more = {}) => keyAgain({ key: k, control: false, meta: false, alt: false, ...more });
  it("is typed where the person was", () => {
    expect(key("a")).toEqual({ keyCode: "a", char: "a" });
    expect(key(" ")).toEqual({ keyCode: "Space", char: " " });
    expect(key("Enter")).toEqual({ keyCode: "Enter", char: "\r" });
  });
  it("types nothing when it is a shortcut, or no character", () => {
    expect(key("c", { meta: true })).toEqual({ keyCode: "c" });
    expect(key("Backspace")).toEqual({ keyCode: "Backspace" });
    expect(key("Shift")).toBeNull();
  });
});

describe("the protocol's keys, sent to one tab", () => {
  const codes = { ArrowUp: "Up" };
  it("types a character on its way down only", () => {
    expect(keysSent({ type: "keyDown", key: "a", text: "a" }, codes)).toEqual([
      { type: "keyDown", keyCode: "a", modifiers: [] },
      { type: "char", keyCode: "a", modifiers: [] },
    ]);
    expect(keysSent({ type: "rawKeyDown", key: "a", text: "a" }, codes)).toHaveLength(1);
    expect(keysSent({ type: "keyUp", key: "a" }, codes)).toEqual([{ type: "keyUp", keyCode: "a", modifiers: [] }]);
  });
  it("knows named keys, codes and modifiers, and says when there is no key", () => {
    expect(keysSent({ type: "keyDown", key: "ArrowUp", modifiers: 10 }, codes)).toEqual([{ type: "keyDown", keyCode: "Up", modifiers: ["control", "shift"] }]);
    expect(keysSent({ type: "keyUp", code: "KeyA" }, codes)).toEqual([{ type: "keyUp", keyCode: "A", modifiers: [] }]);
    expect(keysSent({ type: "keyDown", key: " " }, codes)?.[0].keyCode).toBe("Space");
    expect(keysSent({ type: "keyDown" }, codes)).toBeNull();
  });
});
