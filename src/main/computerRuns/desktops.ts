// A desktop of its own for each agent at work (ops 12-29: «不同agent在不同
// profile工作», in the row Mission Control shows, and the person's own left as
// it is), three at most. What macOS lets be done with one
// is native/desktops.m's: windows get there by way of a screen no monitor
// shows, which the desktop has only while they are moved; then it is back in
// the person's row, where they can look in or swipe to it.
//
// Mission Control opens for about a second when a desktop is added. So one
// stays for the next agent, and all of them go when Mafold quits.

import { log } from "../log";
import { nativePath } from "../paths";
import { readWindows, type AppWindow } from "./plan";
import { fitIn, Homes, late, type Area, type Calls, type Place } from "./screens";

/** How many agents work at once, each on its own. */
export const MAX_DESKTOPS = 3;
const MAX_TRIES = 3;
/** Windows still coming keep the screen; then the desktop joins the row. */
const SETTLE_MS = 1_500;
/** An app that shows no window doesn't keep it for ever. */
const EMPTY_MS = 12_000;
/** Mission Control waits for the person's hands to rest, though not for ever. */
const REST_MS = 1_000;
/** A window is where it is once two looks this far apart say so. */
const LOOK_MS = 150;
const MAX_LOOKS = 10;
const MAX_REST_MS = 10_000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface NativeDesktops {
  /** `name`: its screen's, in System Settings ▸ Displays while it has one. */
  open(n: number, name: string, w: number, h: number): Promise<Area & { desktop: number; how: string }>;
  shut(n: number): Promise<void>;
  /** By macOS's own numbers, waited for: how many went. */
  remove(desktops: number[]): { gone: number; how: string };
  spaces(windows: number[]): number[][];
  showing(): number[];
  idle(): number;
}

/** Null in a binary older than this JavaScript, or on another system. `test`:
 *  the suite's stand-in, and nothing of the Mac's own without one. */
export function loadDesktops(test: { desktops?: string } | null): NativeDesktops | null {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  if (test) return test.desktops ? (require(test.desktops) as NativeDesktops) : null;
  if (process.platform !== "darwin") return null;
  const m = { exports: {} as NativeDesktops };
  try {
    process.dlopen(m, nativePath("desktops.node"));
    return m.exports;
  } catch (e) {
    log("the desktops did not load:", e);
    return null;
  }
}

export class Desktops {
  private readonly lent = new Set<number>();
  /** The desktops there are, by their number here: macOS's own number. */
  private readonly made = new Map<number, number>();
  /** Screens come and go one at a time. */
  private turn: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(
    private readonly n: NativeDesktops,
    /** The person's main screen: a window that fits theirs is whole here. */
    private readonly size: () => { width: number; height: number },
  ) {}

  /** The first one free, ready for windows. `idle`: no call of the run's is
   *  under way, so its windows may move. */
  async lend(idle: () => boolean): Promise<AgentDesktop> {
    let n = 1;
    while (this.lent.has(n)) n++;
    if (n > MAX_DESKTOPS) throw new Error("every desktop is lent");
    this.lent.add(n);
    try {
      const at = await this.open(n);
      return new AgentDesktop(this, n, at.desktop, at, idle);
    } catch (err) {
      this.lent.delete(n);
      throw err;
    }
  }

  open(n: number): Promise<Area & { desktop: number }> {
    return this.next(async () => {
      if (!this.made.has(n)) {
        const until = Date.now() + MAX_REST_MS;
        while (this.n.idle() < REST_MS && Date.now() < until && !this.closed) await sleep(100);
      }
      if (this.closed) throw new Error("Mafold is quitting");
      const { width, height } = this.size();
      const at = await this.n.open(n, "Mafold", width, height);
      if (this.made.get(n) !== at.desktop) log(`computer runs: desktop [${n}] ready, ${at.how}`);
      this.made.set(n, at.desktop);
      return at;
    });
  }

  shut(n: number): Promise<void> {
    return this.next(() => this.n.shut(n));
  }

  free(n: number): void {
    this.lent.delete(n);
  }

  /** Which of these windows aren't on it. One macOS has on none is no window
   *  anybody sees. */
  strays(windows: readonly AppWindow[], desktop: number): AppWindow[] {
    if (!windows.length) return [];
    const on = this.n.spaces(windows.map((w) => w.id));
    return windows.filter((_, i) => on[i]?.length && !on[i].includes(desktop));
  }

  /** Whether the person is looking at it. */
  shows(desktop: number): boolean {
    return this.n.showing().includes(desktop);
  }

  /** The app quits: they go, and what windows are still there join the
   *  person's. Waited for. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (!this.made.size) return;
    const { gone, how } = this.n.remove([...this.made.values()]);
    log(`computer runs: ${gone} of ${this.made.size} desktops removed, ${how}`);
  }

  private next<T>(go: () => Promise<T>): Promise<T> {
    const mine = this.turn.then(go);
    this.turn = mine.catch(() => undefined);
    return mine;
  }
}

export class AgentDesktop implements Place {
  readonly display = null;
  readonly reachable = true;
  private readonly homes = new Homes();
  private readonly tries = new Map<number, number>();
  /** Its screen's place while it has one. */
  private area: Area | null;
  private timer: NodeJS.Timeout | null = null;
  private due = false;
  private moving: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly all: Desktops,
    readonly n: number,
    private desktop: number,
    at: Area,
    private readonly idle: () => boolean,
  ) {
    this.area = at;
    this.settle(EMPTY_MS);
  }

  /** Before each call of the run's: nothing moves under it. `alone`: no other
   *  is under way, so what is due is done now. */
  async still(alone: boolean): Promise<void> {
    await this.moving;
    if (alone && this.due) await this.join();
  }

  async gather(d: Calls, windows: readonly AppWindow[]): Promise<boolean> {
    const strays = this.all.strays(windows.filter((w) => (w.shown || w.away) && (this.tries.get(w.id) ?? 0) < MAX_TRIES), this.desktop);
    if (!strays.length) return false;
    const rested = await this.atRest(d, strays);
    const area = await this.attach();
    let moved = false;
    for (const w of rested) {
      this.tries.set(w.id, (this.tries.get(w.id) ?? 0) + 1);
      try {
        await this.homes.move(d, w, fitIn(w, area));
        moved = true;
      } catch {
        this.tries.set(w.id, MAX_TRIES);
      }
    }
    this.settle(SETTLE_MS);
    return moved;
  }

  /** Them as they are once they hold still. While Mission Control closes, macOS
   *  gives a window's frame as it is drawn, smaller: taken for its own, that is
   *  the size it would be given back in (WeChat, 12-30). */
  private async atRest(d: Calls, windows: AppWindow[]): Promise<AppWindow[]> {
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

  /** The person goes to it, once it is in their row: nothing is brought over. */
  async back(): Promise<void> {
    await this.moving;
    await this.join();
  }

  async leave(d: Calls): Promise<void> {
    this.clear();
    try {
      await late(
        (async () => {
          await this.moving;
          // They are looking at it: its windows stay under their eyes.
          if (this.homes.size && (this.area || !this.all.shows(this.desktop))) {
            await this.attach();
            await this.homes.back(d);
          }
        })(),
      );
    } finally {
      this.clear();
      await this.join().finally(() => this.all.free(this.n));
    }
  }

  private async attach(): Promise<Area> {
    this.clear();
    if (this.area) return this.area;
    const at = await this.all.open(this.n);
    this.desktop = at.desktop;
    return (this.area = at);
  }

  private clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.due = false;
  }

  private settle(ms: number): void {
    this.clear();
    this.timer = setTimeout(() => {
      this.due = true;
      if (this.idle()) void this.join();
    }, ms);
  }

  /** Its screen away: the desktop joins the person's row. */
  private join(): Promise<void> {
    this.clear();
    if (!this.area) return Promise.resolve();
    this.area = null;
    const gone = this.all.shut(this.n).catch((err: unknown) => log("computer runs: a desktop's screen didn't go:", String(err)));
    this.moving = gone;
    return gone;
  }
}
