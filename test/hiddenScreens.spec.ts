// A screen no monitor shows for each agent (computerRuns/hidden.ts), on a Mac
// made of numbers: screen n is 1500 wide and lies 1500 n to the right.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/main/log", () => ({ log: () => {} }));
vi.mock("../src/main/paths", () => ({ nativePath: (n: string) => n }));

import { HiddenScreens } from "../src/main/computerRuns/hidden";
import { AgentScreen } from "../src/main/computerRuns/screens";

function mac() {
  const windows = new Map<number, { x: number; y: number; width: number; height: number }>();
  const screens = new Map<number, number>();
  const did: string[] = [];
  const m = {
    windows, screens, did, fails: "",
    /** How wide window 5 is drawn, look after look; the last one stays. */
    drawn: [] as number[],
    native: {
      open: async (n: number, name: string, w: number, h: number) => {
        if (m.fails) throw new Error(m.fails);
        did.push(`open ${n} ${name} ${w}x${h}`);
        screens.set(n, 1500 * n);
        return { id: 90 + n, x: 1500 * n, y: 0, w, h };
      },
      shut: async (n: number) => {
        did.push(`shut ${n}`);
        screens.delete(n);
      },
      at: (n: number) => (screens.has(n) ? { id: 90 + n, x: screens.get(n)!, y: 0, w: 1470, h: 956 } : null),
      keyed: () => 1e9,
    },
    call: async (name: string, a: Record<string, unknown> = {}) => {
      if (name === "list_windows") return { text: "", picture: null, data: { windows: [...windows].map(([id, b]) => ({ window_id: id, pid: 7, bounds: id === 5 && m.drawn.length ? { ...b, width: m.drawn.shift()! } : b })) } };
      windows.set(Number(a.window_id), { x: Number(a.x), y: Number(a.y), width: Number(a.width), height: Number(a.height) });
      did.push(`put ${a.window_id} ${a.x},${a.y} ${a.width}x${a.height}`);
      return { text: "", picture: null, data: {} };
    },
  };
  return m;
}
const win = (id: number, x = 10, more = {}) => ({ id, pid: 7, title: "", x, y: 40, w: 400, h: 300, shown: true, away: false, z: 1, ...more });
const HOME = { x: 10, y: 40, width: 400, height: 300 };

describe("a hidden screen for each agent", () => {
  beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 50 }));
  afterEach(() => void vi.useRealTimers());
  const all = (m: ReturnType<typeof mac>) => new HiddenScreens(m.native, () => ({ width: 1470, height: 956 }));

  it("lends the first one free, three at most, and tells them from a monitor", async () => {
    const m = mac();
    const a = all(m);
    const [, two] = [await a.lend(), await a.lend(), await a.lend()];
    expect(m.did).toEqual(["open 1 Mafold 1470x956", "open 2 Mafold 1470x956", "open 3 Mafold 1470x956"]);
    expect([a.has(92), a.has(1)]).toEqual([true, false]);
    await expect(a.lend()).rejects.toThrow("every screen");
    await two.free();
    expect(a.has(92)).toBe(false);
    await a.lend();
    expect(m.did.slice(-2)).toEqual(["shut 2", "open 2 Mafold 1470x956"]);
  });
  it("frees one macOS wouldn't make", async () => {
    const m = mac();
    const a = all(m);
    m.fails = "no screen";
    await expect(a.lend()).rejects.toThrow("no screen");
    m.fails = "";
    await a.lend();
    expect(m.did).toEqual(["open 1 Mafold 1470x956"]);
  });
  it("takes an app's windows and gives them back before the screen goes", async () => {
    const m = mac();
    const s = AgentScreen.lent(await all(m).lend());
    m.windows.set(5, HOME);
    // 6 is closed.
    expect(await s.gather(m, [win(5), win(6, 10, { shown: false })])).toBe(true);
    expect(await s.gather(m, [win(5, 1540)])).toBe(false);
    await s.leave(m, true);
    expect(m.did.slice(1)).toEqual(["put 5 1540,40 400x300", "put 5 10,40 400x300", "shut 1"]);
    // One that was being looked at as the run ended stays where it is.
    expect(await s.gather(m, [win(5)])).toBe(false);
  });
  it("gives a window back in its own size, not the one Mission Control drew it in", async () => {
    const m = mac();
    const s = AgentScreen.lent(await all(m).lend());
    m.windows.set(5, HOME);
    m.drawn = [250, 390, 400, 400];
    await s.gather(m, [win(5, 10, { w: 160 })]);
    await s.leave(m, true);
    expect(m.did.slice(1, 3)).toEqual(["put 5 1540,40 400x300", "put 5 10,40 400x300"]);
  });
  it("takes a window the app opens later at once, and knows a screen macOS moved", async () => {
    const m = mac();
    const s = AgentScreen.lent(await all(m).lend());
    m.windows.set(5, HOME);
    await s.gather(m, [win(5)]);
    const looks = vi.spyOn(m, "call");
    expect(await s.gather(m, [win(5, 1540), win(8)])).toBe(true);
    expect(looks.mock.calls.map((c) => c[0])).toEqual(["set_window_frame"]);
    m.screens.set(1, 3000);
    expect(s.holds(win(5, 1540))).toBe(false);
    expect(s.holds(win(5, 3040))).toBe(true);
  });
  it("lets be a window that won't go, until the person has had the app", async () => {
    const m = mac();
    const s = AgentScreen.lent(await all(m).lend());
    let calls = 0;
    const no = { call: async (name: string) => { if (name === "set_window_frame") calls++; throw new Error("no"); } };
    for (let i = 0; i < 5; i++) expect(await s.gather(no, [win(5)])).toBe(false);
    expect([calls, s.stuck(win(5))]).toEqual([1, true]);
    s.again();
    expect(s.stuck(win(5))).toBe(false);
  });
});
