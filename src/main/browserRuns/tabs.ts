// An agent's tabs (cap `browser-runs`, ops 12-12: in your tab row): site tabs
// of the page like any other, in the profile the run uses. The page opens
// each in the background and shows it with the agent's face; the shell takes
// it only once sure it is that tab — a `<webview>` of the page or of a Desk
// it draws, in that profile's session, made after it was asked for: never a
// tab the person already had, whatever answers (a card runs in the page's
// realm). While a run holds a tab it acts as if it had the keyboard (the
// DevTools protocol's focus emulation: the person's own tab keeps the real
// one), keeps a session in each frame from another site (frames.ts: a press
// gets into them only that way), keeps time out of sight, and isn't frozen when the page of tabs is
// put away (siteFreeze.ts). When the run ends the tab stays, the person's.

import { randomUUID } from "node:crypto";
import { webContents as electronWebContents, type WebContents } from "electron";

import { log } from "../log";
import type { Shell } from "../shell";
import { siteSessionOf } from "../siteSessions";
import { BROWSER_RUN_ASK_MS, sessionOfProfile, type BrowserRunsEvent } from "../../shared/desktopHost.generated";

const PROTOCOL = "1.3";

interface Ask {
  profile: string;
  /** The newest contents when it was asked: the tab is newer. */
  after: number;
  timer: NodeJS.Timeout;
  done: (c: WebContents | null) => void;
}

interface Held {
  run: string;
  /** The debugger is attached by us, ours to detach. */
  ours: boolean;
  /** Each frame from another site: its id ⇒ its session (frames.ts). */
  frames: Map<string, string>;
  /** The debugger's messages, heard while the run holds the tab. */
  heard?: (e: unknown, method: string, params: Record<string, unknown>) => void;
}

export interface TabRun {
  id: string;
  agent: string;
  profile: string;
}

export class AgentTabs {
  private readonly asks = new Map<string, Ask>();
  private readonly held = new Map<WebContents, Held>();

  constructor(private readonly shell: Shell) {}

  /** A tab a run holds (siteFreeze.ts leaves its scripts running). */
  holds(c: WebContents): boolean {
    return this.held.has(c);
  }

  /** The sessions of the frames from other sites in a held tab (empty when
   *  the debugger isn't ours to use: DevTools open on the tab). */
  frames(c: WebContents): ReadonlyMap<string, string> {
    return this.held.get(c)?.frames ?? new Map();
  }

  /** Ask the page for a tab on `url`, in the tab stack `stack` names: the tab,
   *  held for the run, or null. */
  open(run: TabRun, url: string, stack?: string): Promise<WebContents | null> {
    const ask = randomUUID();
    const after = Math.max(0, ...electronWebContents.getAllWebContents().map((w) => w.id));
    const got = new Promise<WebContents | null>((done) => {
      const timer = setTimeout(() => this.settle(ask, null), BROWSER_RUN_ASK_MS);
      this.asks.set(ask, { profile: run.profile, after, timer, done });
    });
    const ev: BrowserRunsEvent = { kind: "open", ask, run: run.id, agent: run.agent, profile: run.profile, url, ...(stack ? { stack } : {}) };
    this.shell.emit("browser-runs", JSON.stringify(ev));
    return got.then((c) => {
      if (c) this.hold(c, run.id);
      return c;
    });
  }

  /** The page's answer to an ask (`browserRuns.tab`). */
  answer(ask: string, tab: number | null): void {
    const a = this.asks.get(ask);
    if (!a) return;
    const c = tab === null ? null : this.made(tab, a);
    if (tab !== null && !c) log("browser run: refused a tab that wasn't made for it");
    this.settle(ask, c);
  }

  /** Every ask goes unanswered: nobody shows the tabs any more. */
  dropAsks(): void {
    for (const ask of [...this.asks.keys()]) this.settle(ask, null);
  }

  private settle(ask: string, c: WebContents | null): void {
    const a = this.asks.get(ask);
    if (!a) return;
    this.asks.delete(ask);
    clearTimeout(a.timer);
    a.done(c);
  }

  /** `tab`, if it is the tab made for `a`. */
  private made(tab: number, a: Ask): WebContents | null {
    const c = electronWebContents.fromId(tab);
    if (!c || c.isDestroyed() || c.getType() !== "webview" || c.id <= a.after || this.held.has(c)) return null;
    const host = c.hostWebContents;
    const page = this.shell.page;
    if (!host || !((page && host === page) || this.shell.desk?.hosts(host))) return null;
    return siteSessionOf(c.session)?.partition === sessionOfProfile(a.profile) ? c : null;
  }

  private hold(c: WebContents, run: string): void {
    const h: Held = { run, ours: false, frames: new Map() };
    this.held.set(c, h);
    c.once("destroyed", () => this.held.delete(c));
    c.setBackgroundThrottling(false);
    try {
      if (!c.debugger.isAttached()) {
        c.debugger.attach(PROTOCOL);
        h.ours = true;
        c.debugger.once("detach", () => {
          h.ours = false;
        });
      }
      void c.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true }).catch((err: unknown) => log("browser run: no focus emulation:", String(err)));
      this.followFrames(c, h);
    } catch (err) {
      // DevTools open on the tab has its debugger: the tab works, out of focus.
      log("browser run: tab not attached:", String(err));
    }
  }

  /** A session in each frame from another site, frames in frames included:
   *  auto-attach, flattened, asked again in every frame it attaches. Nothing
   *  waits on the debugger, and no `Runtime.enable` (plan.ts `CDP_ALLOWED`). */
  private followFrames(c: WebContents, h: Held): void {
    const follow = (session?: string) =>
      void c.debugger.sendCommand("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, session).catch((err: unknown) => log("browser run: frames not followed:", String(err)));
    h.heard = (_e, method, params) => {
      if (method === "Target.attachedToTarget") {
        const info = params.targetInfo as { targetId?: string; type?: string } | undefined;
        const session = params.sessionId;
        if (info?.type !== "iframe" || typeof info.targetId !== "string" || typeof session !== "string") return;
        h.frames.set(info.targetId, session);
        follow(session);
      } else if (method === "Target.detachedFromTarget") {
        for (const [frame, session] of h.frames) if (session === params.sessionId) h.frames.delete(frame);
      }
    };
    c.debugger.on("message", h.heard);
    c.debugger.once("detach", () => h.frames.clear());
    follow();
  }

  /** The run is done with `c`: it is the person's again. */
  release(c: WebContents): void {
    const h = this.held.get(c);
    if (!h) return;
    this.held.delete(c);
    if (c.isDestroyed()) return;
    if (h.heard) c.debugger.removeListener("message", h.heard);
    c.setBackgroundThrottling(true);
    if (!h.ours || !c.debugger.isAttached()) return;
    void c.debugger
      .sendCommand("Emulation.setFocusEmulationEnabled", { enabled: false })
      .catch(() => undefined)
      .finally(() => {
        try {
          if (!c.isDestroyed() && c.debugger.isAttached() && !this.held.has(c)) c.debugger.detach();
        } catch (err) {
          log("browser run: tab not detached:", String(err));
        }
      });
  }

  /** Ask the page to close a tab the program is done with. */
  close(run: string, c: WebContents): void {
    const tab = c.id;
    this.release(c);
    const ev: BrowserRunsEvent = { kind: "close", run, tab };
    this.shell.emit("browser-runs", JSON.stringify(ev));
  }
}
