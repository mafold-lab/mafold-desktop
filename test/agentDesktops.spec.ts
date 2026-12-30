// A desktop of its own for each agent (computerRuns/desktops.ts), on a Mac
// made of numbers: 1 is the person's desktop, 101 is agent [1]'s.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/main/log", () => ({ log: () => {} }));
vi.mock("../src/main/paths", () => ({ nativePath: (n: string) => n }));

import { Desktops } from "../src/main/computerRuns/desktops";

const HOME = 1;

function mac() {
  /** Which desktop each window is on, and which agents' screens are there. */
  const on = new Map<number, number>();
  const screens = new Set<number>();
  const did: string[] = [];
  const m = {
    on, screens, did, looking: HOME, idleFor: 5_000, fails: "",
    /** How wide window 5 is drawn, look after look; the last one stays. */
    drawn: [400],
    native: {
      open: async (n: number, name: string, w: number, h: number) => {
        if (m.fails) throw new Error(m.fails);
        did.push(`open ${n} ${name} ${w}x${h}`);
        screens.add(n);
        return { desktop: 100 + n, x: 1500 * n, y: 0, w, h, how: "" };
      },
      shut: async (n: number) => {
        did.push(`shut ${n}`);
        screens.delete(n);
      },
      remove: (ids: number[]) => {
        did.push(`remove ${ids.join()}`);
        return { gone: ids.length, how: "" };
      },
      spaces: (ids: number[]) => ids.map((id) => (on.has(id) ? [on.get(id)!] : [])),
      showing: () => [m.looking, ...[...screens].map((n) => 100 + n)],
      idle: () => m.idleFor,
    },
    /** The driver: a window goes to the desktop showing where it is put. */
    call: async (name: string, a: Record<string, unknown> = {}) => {
      if (name === "list_windows") {
        const width = m.drawn.length > 1 ? m.drawn.shift()! : m.drawn[0];
        const windows = [...on.keys()].map((id) => ({ window_id: id, pid: 7, bounds: { x: 10, y: 40, width: id === 5 ? width : 400, height: 300 } }));
        return { text: "", picture: null, data: { windows } };
      }
      const n = Math.floor(Number(a.x) / 1500);
      if (n && !screens.has(n)) throw new Error("no screen there");
      on.set(Number(a.window_id), n ? 100 + n : m.looking);
      did.push(`put ${a.window_id} ${a.x},${a.y} ${a.width}x${a.height}`);
      return { text: "", picture: null, data: {} };
    },
  };
  return m;
}
const win = (id: number, x = 10, more = {}) => ({ id, pid: 7, title: "", x, y: 40, w: 400, h: 300, shown: true, away: false, z: 1, ...more });

describe("a desktop for each agent", () => {
  beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => void vi.useRealTimers());
  const all = (m: ReturnType<typeof mac>) => new Desktops(m.native, () => ({ width: 1470, height: 956 }));

  it("lends the first one free, three at most", async () => {
    const m = mac();
    const a = all(m);
    const [one, two, three] = [await a.lend(() => true), await a.lend(() => true), await a.lend(() => true)];
    expect([one.n, two.n, three.n]).toEqual([1, 2, 3]);
    expect(m.did[1]).toBe("open 2 Mafold 1470x956");
    await expect(a.lend(() => true)).rejects.toThrow("every desktop");
    await two.leave(m);
    expect((await a.lend(() => true)).n).toBe(2);
  });
  it("takes an app's windows, joins the person's row, and gives them back at the end", async () => {
    const m = mac();
    const s = await all(m).lend(() => true);
    m.on.set(5, HOME);
    // 6 is closed: macOS has it on none.
    expect(await s.gather(m, [win(5), win(6, 10, { shown: false, away: true })])).toBe(true);
    expect(m.on.get(5)).toBe(101);
    expect(m.did.at(-1)).toBe("put 5 1540,40 400x300");
    await vi.advanceTimersByTimeAsync(1_600);
    expect(m.screens.size).toBe(0);
    expect(await s.gather(m, [win(5, 40, { shown: false, away: true })])).toBe(false);
    await s.leave(m);
    expect([m.on.get(5), m.screens.size]).toEqual([HOME, 0]);
    expect(m.did.at(-2)).toBe("put 5 10,40 400x300");
  });
  it("gives a window back in its own size, not the one Mission Control drew it in", async () => {
    const m = mac();
    const s = await all(m).lend(() => true);
    m.on.set(5, HOME);
    m.drawn = [250, 390, 400];
    expect(await s.gather(m, [win(5, 10, { w: 160 })])).toBe(true);
    expect(m.did.at(-1)).toBe("put 5 1540,40 400x300");
    await s.leave(m);
    expect(m.did.at(-2)).toBe("put 5 10,40 400x300");
  });
  it("takes a window that comes later", async () => {
    const m = mac();
    const s = await all(m).lend(() => true);
    m.on.set(5, HOME);
    await s.gather(m, [win(5)]);
    await vi.advanceTimersByTimeAsync(1_600);
    m.on.set(8, HOME);
    expect(await s.gather(m, [win(5), win(8)])).toBe(true);
    expect([m.on.get(5), m.on.get(8), m.did.filter((x) => x.startsWith("open")).length]).toEqual([101, 101, 2]);
  });
  it("moves nothing under a call: what is due waits for the next", async () => {
    const m = mac();
    let busy = true;
    const s = await all(m).lend(() => !busy);
    m.on.set(5, HOME);
    await s.gather(m, [win(5)]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(m.screens.size).toBe(1);
    await s.still(false);
    expect(m.screens.size).toBe(1);
    await s.still(true);
    expect(m.screens.size).toBe(0);
    busy = false;
  });
  it("is in the row before the person goes to it, and stays under their eyes", async () => {
    const m = mac();
    const s = await all(m).lend(() => true);
    m.on.set(5, HOME);
    await s.gather(m, [win(5)]);
    await s.back();
    expect([m.screens.size, m.on.get(5)]).toEqual([0, 101]);
    m.looking = 101;
    await s.leave(m);
    expect(m.on.get(5)).toBe(101);
  });
  it("waits for the person's hands before Mission Control opens, once a desktop", async () => {
    const m = mac();
    const a = all(m);
    m.idleFor = 0;
    const first = a.lend(() => true);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(m.did).toEqual([]);
    m.idleFor = 2_000;
    await vi.advanceTimersByTimeAsync(200);
    const s = await first;
    await s.leave(m);
    m.idleFor = 0;
    expect((await a.lend(() => true)).n).toBe(1);
  });
  it("frees one macOS wouldn't make, and lets be a window that won't go", async () => {
    const m = mac();
    const a = all(m);
    m.fails = "no +";
    await expect(a.lend(() => true)).rejects.toThrow("no +");
    m.fails = "";
    const s = await a.lend(() => true);
    expect(s.n).toBe(1);
    m.on.set(5, HOME);
    let calls = 0;
    const no = { call: async (name: string) => { if (name === "set_window_frame") calls++; throw new Error("no"); } };
    for (let i = 0; i < 5; i++) expect(await s.gather(no, [win(5)])).toBe(false);
    expect(calls).toBe(1);
  });
  it("takes them all out of the row when Mafold quits", async () => {
    const m = mac();
    const a = all(m);
    await a.lend(() => true);
    await a.lend(() => true);
    a.close();
    a.close();
    expect(m.did.filter((x) => x.startsWith("remove"))).toEqual(["remove 101,102"]);
    await expect(a.open(3)).rejects.toThrow("quitting");
  });
});
