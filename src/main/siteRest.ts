// A site tab nobody has looked at for a while rests (cap `site-rest`, ops
// 12-21 「类似chrome那种 会freeze tab」): behind another tab for REST_MS, it goes
// still the way a tab put away does (siteFreeze.ts), and comes back as it was
// when it is looked at. The page says which tabs are unseen; the wait and what
// keeps a tab going are the shell's, which can hear it:
//   - it plays sound: it waits, and REST_MS starts again when the sound ends,
//     so the gap between two songs doesn't stop the music;
//   - the person gave this page the microphone or the camera: it may be a
//     call, and a quiet call is still a call. Until it goes to another page;
//   - an agent's run has it (browserRuns/);
//   - its DevTools are open.
// A site can't send notifications here (policy.ts), so none are missed.

import type { WebContents } from "electron";

import { mayBeCall } from "./siteCalls";
import type { SiteFreezes } from "./siteFreeze";
import { pageSite } from "./sites";
import type { Shell } from "./shell";

/** A page's file tabs wait as long (mafold-web AppPage `FILE_UNSEEN_MS`). */
export const REST_MS = 5 * 60_000;

interface Unseen {
  timer: NodeJS.Timeout;
  stop: () => void;
}

export class SiteRests {
  private unseen = new Map<WebContents, Unseen>();

  constructor(
    private shell: Shell,
    private freezes: SiteFreezes,
    private ms = REST_MS,
  ) {}

  /** `restSite(tab, unseen)`: false when `tab` isn't a site of the page. */
  set(tab: number, unseen: boolean): Promise<boolean> {
    const c = pageSite(this.shell, tab);
    if (!c) return Promise.resolve(false);
    if (unseen) {
      if (!this.unseen.has(c)) this.watch(tab, c);
      return Promise.resolve(true);
    }
    this.unseen.get(c)?.stop();
    return this.freezes.set(tab, false, "unseen");
  }

  private watch(tab: number, c: WebContents): void {
    const wait = () => setTimeout(() => this.due(tab, c), this.ms);
    const u: Unseen = {
      timer: wait(),
      stop: () => {
        clearTimeout(u.timer);
        this.unseen.delete(c);
        c.removeListener("destroyed", u.stop);
        c.removeListener("audio-state-changed", again);
      },
    };
    const again = () => {
      clearTimeout(u.timer);
      u.timer = wait();
    };
    c.on("audio-state-changed", again);
    c.once("destroyed", u.stop);
    this.unseen.set(c, u);
  }

  private due(tab: number, c: WebContents): void {
    const u = this.unseen.get(c);
    if (!u || c.isDestroyed()) return;
    if (c.isCurrentlyAudible() || mayBeCall(c) || this.shell.browserRuns?.holds(c) || c.isDevToolsOpened()) {
      u.timer = setTimeout(() => this.due(tab, c), this.ms);
      return;
    }
    void this.freezes.set(tab, true, "unseen");
  }
}
