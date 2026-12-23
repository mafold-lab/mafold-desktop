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
import { BROWSER_RUN_ASK_MS, sessionOfProfile, type BrowserRow, type BrowserRunsEvent, type BrowserRunState } from "../../shared/desktopHost.generated";

const PROTOCOL = "1.3";

interface Ask {
  profile: string;
  /** The newest contents when it was asked: the tab is newer. */
  after: number;
  /** The run taking a tab back (`resume`): one its agent's run held will do
   *  too, or one it holds itself. */
  by?: { run: string; agent: string };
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
  heard?: (e: unknown, method: string, params: Record<string, unknown>, session?: string) => void;
  /** A page asking for a file asks the run, not the person (`picks`). */
  picks: boolean;
  /** An upload waiting for the page to ask for its file. */
  waiting?: (asked: FileAsk) => void;
}

export interface TabRun {
  id: string;
  agent: string;
  profile: string;
  /** Its tabs are the person's for now unless `working`. */
  state: BrowserRunState;
}

/** A page asked for a file: which input, in which frame's session. No input
 *  when it asked some other way (`showOpenFilePicker`). */
export interface FileAsk {
  many: boolean;
  input?: number;
  session?: string;
}

export class AgentTabs {
  private readonly asks = new Map<string, Ask>();
  private readonly rows = new Map<string, (row: BrowserRow | null) => void>();
  private readonly held = new Map<WebContents, Held>();
  /** Whose run held each tab, kept once the run is over: what an agent may
   *  take back, whatever the page says. */
  private readonly whose = new WeakMap<WebContents, string>();
  /** Tabs just let go, until our debugger is off them. */
  private readonly going = new WeakMap<WebContents, Promise<unknown>>();

  constructor(
    private readonly shell: Shell,
    /** A held tab's page asked for a file, and no upload waits for it. */
    private readonly unanswered: (c: WebContents) => void,
  ) {}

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
  async open(run: TabRun, url: string, stack?: string): Promise<WebContents | null> {
    const c = await this.askTab(run.profile, null, (ask) => ({ kind: "open", ask, run: run.id, agent: run.agent, profile: run.profile, url, ...(stack ? { stack } : {}) }));
    if (c) this.hold(c, run);
    return c;
  }

  /** Ask the page for the tab `tab` names in its row, one an earlier run of
   *  this agent's left, or one the run has: that tab, held for the run, or
   *  null. Loaded all along
   *  it is the one that run held; loaded for this, it is a new one. */
  async resume(run: TabRun, tab: string): Promise<WebContents | null> {
    const c = await this.askTab(run.profile, { run: run.id, agent: run.agent }, (ask) => ({ kind: "resume", ask, run: run.id, agent: run.agent, profile: run.profile, tab }));
    if (!c) return null;
    if (this.held.get(c)?.run === run.id) return c;
    await this.going.get(c);
    if (c.isDestroyed()) return null;
    const hold = () => this.hold(c, run);
    if (this.shell.siteFreezes) await this.shell.siteFreezes.wake(c, hold);
    else hold();
    return c.isDestroyed() || this.held.get(c)?.run !== run.id ? null : c;
  }

  private askTab(profile: string, by: { run: string; agent: string } | null, event: (ask: string) => BrowserRunsEvent): Promise<WebContents | null> {
    const ask = randomUUID();
    const after = Math.max(0, ...electronWebContents.getAllWebContents().map((w) => w.id));
    return new Promise((done) => {
      const timer = setTimeout(() => this.settle(ask, null), BROWSER_RUN_ASK_MS);
      this.asks.set(ask, { profile, after, ...(by ? { by } : {}), timer, done });
      this.shell.emit("browser-runs", JSON.stringify(event(ask)));
    });
  }

  /** The tabs open in the app, whoever's, once the page has closed those
   *  `close` names; null unanswered for `ms`. */
  row(run: TabRun, close?: string[], ms = BROWSER_RUN_ASK_MS): Promise<BrowserRow | null> {
    const ask = randomUUID();
    return new Promise((done) => {
      const settle = (row: BrowserRow | null) => {
        clearTimeout(timer);
        this.rows.delete(ask);
        done(row);
      };
      const timer = setTimeout(() => settle(null), ms);
      this.rows.set(ask, settle);
      const ev: BrowserRunsEvent = { kind: "row", ask, run: run.id, agent: run.agent, ...(close ? { close } : {}) };
      this.shell.emit("browser-runs", JSON.stringify(ev));
    });
  }

  /** The page's answer to a `row` (`browserRuns.row`). */
  answerRow(ask: string, row: BrowserRow): void {
    this.rows.get(ask)?.(row);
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
    for (const settle of [...this.rows.values()]) settle(null);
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
    if (!c || c.isDestroyed() || c.getType() !== "webview") return null;
    const held = this.held.get(c);
    if (held && held.run !== a.by?.run) return null;
    if (c.id <= a.after && (!a.by || this.whose.get(c) !== a.by.agent)) return null;
    const host = c.hostWebContents;
    const page = this.shell.page;
    if (!host || !((page && host === page) || this.shell.desk?.hosts(host))) return null;
    return siteSessionOf(c.session)?.partition === sessionOfProfile(a.profile) ? c : null;
  }

  private hold(c: WebContents, run: TabRun): void {
    const h: Held = { run: run.id, ours: false, frames: new Map(), picks: run.state === "working" };
    this.held.set(c, h);
    this.whose.set(c, run.agent);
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
    const follow = (session?: string) => {
      if (h.picks) this.intercept(c, true, session);
      void c.debugger.sendCommand("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, session).catch((err: unknown) => log("browser run: frames not followed:", String(err)));
    };
    h.heard = (_e, method, params, session) => {
      if (method === "Target.attachedToTarget") {
        const info = params.targetInfo as { targetId?: string; type?: string } | undefined;
        const its = params.sessionId;
        if (info?.type !== "iframe" || typeof info.targetId !== "string" || typeof its !== "string") return;
        h.frames.set(info.targetId, its);
        follow(its);
      } else if (method === "Target.detachedFromTarget") {
        for (const [frame, its] of h.frames) if (its === params.sessionId) h.frames.delete(frame);
      } else if (method === "Page.fileChooserOpened") {
        const input = typeof params.backendNodeId === "number" ? params.backendNodeId : undefined;
        const asked: FileAsk = { many: params.mode === "selectMultiple", input, session: session || undefined };
        if (h.waiting) h.waiting(asked);
        else this.unanswered(c);
      }
    };
    c.debugger.on("message", h.heard);
    c.debugger.once("detach", () => h.frames.clear());
    follow();
  }

  /** While a run works in its tabs, a page there that asks for a file gets no
   *  dialog — it would come up over whatever the person is doing — and the
   *  run answers instead (`fileAsk`). While they are the person's, it does. */
  picks(run: string, on: boolean): void {
    for (const [c, h] of this.held) {
      if (h.run !== run || h.picks === on) continue;
      h.picks = on;
      if (c.isDestroyed() || !h.ours) continue;
      for (const session of [undefined, ...h.frames.values()]) this.intercept(c, on, session);
    }
  }

  private intercept(c: WebContents, on: boolean, session?: string): void {
    const failed = (err: unknown) => log("browser run: file dialogs not taken:", String(err));
    // Said only to who has `Page` on.
    if (on) void c.debugger.sendCommand("Page.enable", {}, session).catch(failed);
    void c.debugger.sendCommand("Page.setInterceptFileChooserDialog", { enabled: on }, session).catch(failed);
  }

  /** The next time the tab's page asks for a file, or null after `ms`. */
  fileAsk(c: WebContents, ms: number): Promise<FileAsk | null> {
    const h = this.held.get(c);
    if (!h?.ours) return Promise.resolve(null);
    return new Promise((resolve) => {
      const settle = (asked: FileAsk | null) => {
        clearTimeout(timer);
        h.waiting = undefined;
        resolve(asked);
      };
      const timer = setTimeout(() => settle(null), ms);
      h.waiting = settle;
    });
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
    const gone = c.debugger
      .sendCommand("Emulation.setFocusEmulationEnabled", { enabled: false })
      .catch(() => undefined)
      .finally(() => {
        try {
          if (!c.isDestroyed() && c.debugger.isAttached() && !this.held.has(c)) c.debugger.detach();
        } catch (err) {
          log("browser run: tab not detached:", String(err));
        }
      });
    this.going.set(c, gone);
  }

  /** Ask the page to close a tab the program is done with. */
  close(run: string, c: WebContents): void {
    const tab = c.id;
    this.release(c);
    const ev: BrowserRunsEvent = { kind: "close", run, tab };
    this.shell.emit("browser-runs", JSON.stringify(ev));
  }
}
