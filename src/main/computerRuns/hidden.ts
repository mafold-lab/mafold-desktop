// The screens agents work on, one each, three at most: by native/screens.m, in
// this app. The person sees nothing of them (ops 12-30, «完全后台»): no desktop
// is added to their row and Mission Control never opens, as it did for each of
// 0.1.56's and 0.1.57's. A binary without it has the driver's own screen, for
// one agent at a time (screens.ts).

import { log } from "../log";
import { nativePath } from "../paths";
import type { Area } from "./screens";

/** How many agents work at once, each on its own. */
export const MAX_SCREENS = 3;

type Placed = Area & { id: number };

export interface NativeScreens {
  /** `name`: what macOS calls it, in System Settings ▸ Displays. */
  open(n: number, name: string, w: number, h: number): Promise<Placed>;
  shut(n: number): Promise<void>;
  /** Null once it is gone. */
  at(n: number): Placed | null;
  /** Ms since the person last pressed or let go of ⌘ or another modifier. */
  keyed(): number;
}

/** Null in a binary older than this JavaScript, or on another system. `test`:
 *  the suite's stand-in, and nothing of the Mac's own without one. */
export function loadScreens(test: { screens?: string } | null): NativeScreens | null {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  if (test) return test.screens ? (require(test.screens) as NativeScreens) : null;
  if (process.platform !== "darwin") return null;
  const m = { exports: {} as NativeScreens };
  try {
    process.dlopen(m, nativePath("screens.node"));
    return m.exports;
  } catch (e) {
    log("the hidden screens did not load:", String(e).slice(0, 200));
    return null;
  }
}

/** One that is lent. */
export interface Lent {
  /** Where it is now: macOS may move it when another comes or goes. */
  area(): Area;
  free(): Promise<void>;
}

export class HiddenScreens {
  private readonly lent = new Set<number>();
  /** They come and go one at a time. */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(
    readonly native: NativeScreens,
    /** The person's main screen: a window that fits theirs is whole here. */
    private readonly size: () => { width: number; height: number },
  ) {}

  /** The first one free, ready for windows. */
  async lend(): Promise<Lent> {
    let n = 1;
    while (this.lent.has(n)) n++;
    if (n > MAX_SCREENS) throw new Error("every screen is lent");
    this.lent.add(n);
    try {
      const { width, height } = this.size();
      let last: Area = await this.next(() => this.native.open(n, "Mafold", width, height));
      return {
        area: () => (last = this.native.at(n) ?? last),
        free: () => this.next(() => this.native.shut(n)).finally(() => this.lent.delete(n)),
      };
    } catch (err) {
      this.lent.delete(n);
      throw err;
    }
  }

  /** Whether macOS's screen of this number is one of them, and no monitor. */
  has(id: number): boolean {
    return [...this.lent].some((n) => this.native.at(n)?.id === id);
  }

  private next<T>(go: () => Promise<T>): Promise<T> {
    const mine = this.turn.then(go);
    this.turn = mine.catch(() => undefined);
    return mine;
  }
}
