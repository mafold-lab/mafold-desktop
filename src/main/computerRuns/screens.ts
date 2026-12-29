// The screen an agent works on (ops 12-29: computer use must leave the
// person's main screen as it is). By default a desktop of its own
// (desktops.ts); where macOS gives none, a screen no monitor shows, made by the
// driver (`agent_display`) when the run opens its first app and gone with the
// run; or a second or third monitor of theirs; or "here", each window where it
// is. The windows of the apps it opens are moved
// there, and back to where they were when the run ends or the person takes
// over. Windows macOS won't move (full screen) stay, and are worked in there.

import type { Driver } from "./driver";
import type { AppWindow } from "./plan";

/** `number`: a monitor of the person's, 2 or more; 1 is their main one. */
export type ScreenWant = "hidden" | "here" | number;

export interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** `name` is what macOS calls it (System Settings ▸ Displays, a window's "Move
 *  to …"), ops's words 12-29; [1]: one program works at a time. */
const HIDDEN = { width: 1920, height: 1200, name: "[1] Used by Mafold" };
/** From the screen's edge, clear of the menu bar macOS draws on it. */
const EDGE = 40;
const MAX_TRIES = 3;
/** Giving everything back takes no longer than this. */
const BACK_MS = 8_000;

/** Whether a window is on a screen: its middle is. */
export const isIn = (w: Area, a: Area): boolean => {
  const [x, y] = [w.x + w.w / 2, w.y + w.h / 2];
  return x >= a.x && x < a.x + a.w && y >= a.y && y < a.y + a.h;
};

/** Where a window goes on a screen: its own size, where that fits. `top`: kept
 *  free along the screen's top. */
export function fitIn(w: Area, a: Area, top = EDGE): Area {
  const [width, height] = [Math.min(w.w, a.w - 2 * EDGE), Math.min(w.h, a.h - top - EDGE)];
  return { x: a.x + EDGE, y: a.y + top, w: width, h: height };
}

/** The person's monitors other than the main one, left to right: monitor 2 is
 *  the first of them. */
export function monitor(displays: ReadonlyArray<{ id: number; bounds: { x: number; y: number; width: number; height: number } }>, main: number, n: number): { id: number; area: Area } | null {
  const others = displays.filter((d) => d.id !== main).sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
  const d = others[n - 2];
  return d ? { id: d.id, area: { x: d.bounds.x, y: d.bounds.y, w: d.bounds.width, h: d.bounds.height } } : null;
}

export type Calls = Pick<Driver, "call">;

/** Where a run's windows are worked in. */
export interface Place {
  /** The monitor it is, for the bar; null: none of the person's. */
  readonly display: number | null;
  /** The person can go to it: an app they take over stays there. */
  readonly reachable: boolean;
  /** Before each call of the run's; `alone`: no other is under way. */
  still(alone: boolean): Promise<void>;
  /** Bring an app's windows here. True: one moved, so where they are is news. */
  gather(d: Calls, windows: readonly AppWindow[]): Promise<boolean>;
  /** An app's windows back to the person, who took it over. */
  back(d: Calls, pid: number): Promise<void>;
  /** The end: every window back. `d` is the run's own driver, or a new one
   *  after that was stopped, whose screen went with it. */
  leave(d: Calls, own: boolean): Promise<void>;
}

const put = async (d: Calls, pid: number, id: number, at: Area): Promise<void> => {
  await d.call("set_window_frame", { pid, window_id: id, x: at.x, y: at.y, width: at.w, height: at.h });
};

/** Where each window was, before it was moved. */
export class Homes {
  private readonly at = new Map<number, { pid: number; at: Area }>();

  get size(): number {
    return this.at.size;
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
export async function late(all: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const over = new Promise<void>((r) => (timer = setTimeout(r, BACK_MS)));
  await Promise.race([all, over]).finally(() => clearTimeout(timer));
}

export class AgentScreen implements Place {
  readonly reachable = false;
  private readonly homes = new Homes();
  /** How often each was moved here: one that doesn't stay is let be. */
  private readonly tries = new Map<number, number>();

  /** `hidden`: the driver's number for it; null for a monitor. `display`: the
   *  monitor's, for the bar. */
  private constructor(
    readonly area: Area,
    readonly hidden: number | null,
    readonly display: number | null,
  ) {}

  static async ownOne(d: Calls): Promise<AgentScreen> {
    const { data } = await d.call("agent_display", { action: "create", ...HIDDEN });
    const [id, x, y, w, h] = [data.display_id, data.x, data.y, data.width, data.height].map(Number);
    if (![id, x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) throw new Error("the driver made no screen");
    return new AgentScreen({ x, y, w, h }, id, null);
  }

  static onMonitor(m: { id: number; area: Area }): AgentScreen {
    return new AgentScreen(m.area, null, m.id);
  }

  async still(): Promise<void> {}

  async gather(d: Calls, windows: readonly AppWindow[]): Promise<boolean> {
    let moved = false;
    for (const w of windows) {
      // Closed or minimised: nobody sees it.
      const tried = this.tries.get(w.id) ?? 0;
      if (!(w.shown || w.away) || tried >= MAX_TRIES || isIn(w, this.area)) continue;
      this.tries.set(w.id, tried + 1);
      try {
        await this.homes.move(d, w, fitIn(w, this.area));
        moved = true;
      } catch {
        this.tries.set(w.id, MAX_TRIES);
      }
    }
    return moved;
  }

  async back(d: Calls, pid?: number): Promise<void> {
    for (const id of await this.homes.back(d, pid)) this.tries.delete(id);
  }

  /** Every window back, then the screen away. */
  async leave(d: Calls, own: boolean): Promise<void> {
    await late(
      (async () => {
        await this.back(d);
        if (own && this.hidden !== null) await d.call("agent_display", { action: "remove", display_id: this.hidden });
      })(),
    );
  }
}
