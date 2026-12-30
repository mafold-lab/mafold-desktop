// The screen an agent works on (ops 12-29: computer use must leave the
// person's main screen as it is; 12-30: all of it out of their sight). By
// default one no monitor shows: this app's own (hidden.ts), or the driver's
// (`agent_display`) in a binary without those; made when the run opens its
// first app and gone with the run. Or a second or third monitor of theirs.
// Every app it opens is worked in there, one the person has open or is in as
// well, never where it was: its windows are moved, and back when the run ends
// or the person takes over. One that won't move (full screen) isn't touched
// while they can see it.

import { log } from "../log";
import type { Driver } from "./driver";
import type { Lent } from "./hidden";
import { readWindows, type AppWindow } from "./plan";

/** `number`: a monitor of the person's, 2 or more; 1 is their main one. */
export type ScreenWant = "hidden" | number;

export interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** `name` is what macOS calls it (System Settings ▸ Displays, a window's "Move
 *  to …"). */
const HIDDEN = { width: 1920, height: 1200, name: "Mafold" };
/** From the screen's edge, clear of the menu bar macOS draws on it. */
const EDGE = 40;
const MAX_TRIES = 3;
/** Giving everything back takes no longer than this. */
const BACK_MS = 8_000;
/** A window is where it is once two looks this far apart say so. */
const LOOK_MS = 150;
const MAX_LOOKS = 10;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Whether a window is on a screen: its middle is. */
export const isIn = (w: Area, a: Area): boolean => {
  const [x, y] = [w.x + w.w / 2, w.y + w.h / 2];
  return x >= a.x && x < a.x + a.w && y >= a.y && y < a.y + a.h;
};

/** Where a window goes on a screen: its own size, where that fits. */
export function fitIn(w: Area, a: Area): Area {
  const [width, height] = [Math.min(w.w, a.w - 2 * EDGE), Math.min(w.h, a.h - 2 * EDGE)];
  return { x: a.x + EDGE, y: a.y + EDGE, w: width, h: height };
}

/** The person's monitors other than the main one, left to right: monitor 2 is
 *  the first of them. */
export function monitor(displays: ReadonlyArray<{ id: number; bounds: { x: number; y: number; width: number; height: number } }>, main: number, n: number): { id: number; area: Area } | null {
  const others = displays.filter((d) => d.id !== main).sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
  const d = others[n - 2];
  return d ? { id: d.id, area: { x: d.bounds.x, y: d.bounds.y, w: d.bounds.width, h: d.bounds.height } } : null;
}

export type Calls = Pick<Driver, "call">;

const put = async (d: Calls, pid: number, id: number, at: Area): Promise<void> => {
  await d.call("set_window_frame", { pid, window_id: id, x: at.x, y: at.y, width: at.w, height: at.h });
};

/** Where each window was, before it was moved. */
class Homes {
  private readonly at = new Map<number, { pid: number; at: Area }>();

  has(pid: number): boolean {
    return [...this.at.values()].some((w) => w.pid === pid);
  }

  async move(d: Calls, w: AppWindow, to: Area): Promise<void> {
    await put(d, w.pid, w.id, to);
    if (!this.at.has(w.id)) this.at.set(w.id, { pid: w.pid, at: { x: w.x, y: w.y, w: w.w, h: w.h } });
  }

  /** Windows back to where they were: an app's, or all. Which ones. */
  async back(d: Calls, pid?: number): Promise<number[]> {
    const gone: number[] = [];
    for (const [id, home] of [...this.at]) {
      if (pid !== undefined && home.pid !== pid) continue;
      this.at.delete(id);
      gone.push(id);
      // Closed since, or its app is gone: nothing to put back.
      await put(d, home.pid, id, home.at).catch(() => undefined);
    }
    return gone;
  }
}

/** What gives everything back, and no longer than that may take. */
async function late(all: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const over = new Promise<void>((r) => (timer = setTimeout(() => (log(`computer runs: windows not all put back within ${BACK_MS / 1000} s`), r()), BACK_MS)));
  await Promise.race([all, over]).finally(() => clearTimeout(timer));
}

/** Them as they are once they hold still. While Mission Control opens or closes,
 *  macOS gives a window's frame as it is drawn, smaller: taken for its own,
 *  that is the size it would be given back in (WeChat, 12-30). */
async function atRest(d: Calls, windows: AppWindow[]): Promise<AppWindow[]> {
  let was = windows;
  for (let i = 0; i < MAX_LOOKS; i++) {
    await sleep(LOOK_MS);
    const now: AppWindow[] = [];
    try {
      for (const pid of new Set(was.map((w) => w.pid))) now.push(...readWindows((await d.call("list_windows", { pid })).data));
    } catch {
      break;
    }
    // One closed since is nobody's to move.
    const same = was.flatMap((w) => now.find((n) => n.id === w.id) ?? []);
    if (same.length === was.length && same.every((n, j) => n.x === was[j].x && n.y === was[j].y && n.w === was[j].w && n.h === was[j].h)) break;
    was = same;
  }
  return was;
}

export class AgentScreen {
  private readonly homes = new Homes();
  /** How often each was moved here: one that doesn't stay is let be. */
  private readonly tries = new Map<number, number>();
  /** Windows come and go one thing after another. */
  private turn: Promise<unknown> = Promise.resolve();
  private over = false;

  private constructor(
    private readonly place: () => Area,
    /** The monitor's number, for the bar; null: none of the person's. */
    readonly display: number | null,
    /** What takes the screen away: `own`: by the run's own driver. */
    private readonly drop: (d: Calls, own: boolean) => Promise<unknown>,
    /** It is the driver's, and goes when that does. */
    readonly drivers = false,
  ) {}

  static lent(l: Lent): AgentScreen {
    return new AgentScreen(l.area, null, l.free);
  }

  static async ofDriver(d: Calls): Promise<AgentScreen> {
    const { data } = await d.call("agent_display", { action: "create", ...HIDDEN });
    const [id, x, y, w, h] = [data.display_id, data.x, data.y, data.width, data.height].map(Number);
    if (![id, x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) throw new Error("the driver made no screen");
    return new AgentScreen(() => ({ x, y, w, h }), null, async (by, own) => own && by.call("agent_display", { action: "remove", display_id: id }), true);
  }

  static onMonitor(m: { id: number; area: Area }): AgentScreen {
    return new AgentScreen(() => m.area, m.id, async () => undefined);
  }

  holds(w: AppWindow): boolean {
    return isIn(w, this.place());
  }

  /** Bring an app's windows here. True: some moved, so where they are is news. */
  gather(d: Calls, windows: readonly AppWindow[]): Promise<boolean> {
    return this.next(() => this.take(d, windows));
  }

  private async take(d: Calls, windows: readonly AppWindow[]): Promise<boolean> {
    if (this.over) return false;
    // Closed or minimised: nobody sees it.
    const out = windows.filter((w) => (w.shown || w.away) && (this.tries.get(w.id) ?? 0) < MAX_TRIES && !this.holds(w));
    if (!out.length) return false;
    let moved = false;
    // One it opened while it is worked in goes at once: it is over the person's.
    const known = this.homes.has(out[0].pid);
    for (const w of known ? out : await atRest(d, out)) {
      this.tries.set(w.id, (this.tries.get(w.id) ?? 0) + 1);
      try {
        await this.homes.move(d, w, fitIn(w, this.place()));
        moved = true;
      } catch {
        this.tries.set(w.id, MAX_TRIES);
      }
    }
    return moved;
  }

  /** One that won't come, in the person's sight. */
  stuck(w: AppWindow): boolean {
    return w.shown && (this.tries.get(w.id) ?? 0) >= MAX_TRIES && !this.holds(w);
  }

  /** The person had the app since: what wouldn't come may now. */
  again(): void {
    this.tries.clear();
  }

  /** An app's windows back to the person, who took it over; or all. */
  back(d: Calls, pid?: number): Promise<void> {
    return this.next(async () => {
      for (const id of await this.homes.back(d, pid)) this.tries.delete(id);
    });
  }

  /** The end: every window back, then the screen away. `d` is the run's own
   *  driver, or a new one after that was stopped, whose screen went with it. */
  async leave(d: Calls, own: boolean): Promise<void> {
    this.over = true;
    try {
      await late(this.back(d));
    } finally {
      await late(this.drop(d, own));
    }
  }

  private next<T>(go: () => Promise<T>): Promise<T> {
    const mine = this.turn.then(go);
    this.turn = mine.catch(() => undefined);
    return mine;
  }
}
