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
import { PICKERS_WORLD, pickersScript } from "./pickers";
import { BROWSER_RUN_ASK_MS, BROWSER_RUN_PLACE_MS, type PlaceSession, sessionOfProfile, type BrowserRow, type BrowserRunsEvent, type BrowserRunState } from "../../shared/desktopHost.generated";

const PROTOCOL = "1.3";
/** How long a tab let go of may take to hear it. */
const LET_GO_MS = 2_000;

interface Ask {
  profile: string;
  /** The newest contents when it was asked: the tab is newer. */
  after: number;
  /** The run taking a tab back (`resume`): one its agent's run held will do
   *  too, or one it holds itself. */
  by?: { run: string; agent: string };
  /** The tab is for this page of ours (place.ts). */
  place?: Placed;
  timer: NodeJS.Timeout;
  done: (c: WebContents | null) => void;
}

/** A page of ours that draws one `mafold://` file or app, and who as. */
export interface Placed {
  url: string;
  who: PlaceSession;
}

interface Held {
  run: string;
  /** The debugger is attached by us, ours to detach. */
  ours: boolean;
  /** Each frame from another site: its id ⇒ its session (frames.ts). */
  frames: Map<string, string>;
  /** The debugger's messages, heard while the run holds the tab. */
  heard?: (e: unknown, method: string, params: Record<string, unknown>, session?: string) => void;
  /** A page asking for a file asks the run, not the person, and no press opens
   *  a list or a picker over them (`picks`). */
  picks: boolean;
  /** What stops a list or a picker in the pages to come, by session. */
  stops: Map<string | undefined, Promise<string | undefined>>;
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
  private readonly placeAsks = new Map<string, (who: PlaceSession | null) => void>();
  /** The place each tab was opened on: its page is signed in, and no other. */
  private readonly places = new WeakMap<WebContents, Placed>();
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
  async open(run: TabRun, url: string, stack?: string, place?: Placed): Promise<WebContents | null> {
    const c = await this.askTab(run.profile, null, (ask) => ({ kind: "open", ask, run: run.id, agent: run.agent, profile: run.profile, url, ...(stack ? { stack } : {}) }), place);
    if (c) this.hold(c, run);
    return c;
  }

  /** Ask the page for the tab `tab` names in its row, one an earlier run of
   *  this agent's left, or one the run has: that tab, held for the run, or
   *  null. Loaded all along
   *  it is the one that run held; loaded for this, it is a new one. */
  async resume(run: TabRun, tab: string, place?: Placed): Promise<WebContents | null> {
    const c = await this.askTab(run.profile, { run: run.id, agent: run.agent }, (ask) => ({ kind: "resume", ask, run: run.id, agent: run.agent, profile: run.profile, tab }), place);
    if (!c) return null;
    if (this.held.get(c)?.run === run.id) return c;
    await this.going.get(c);
    if (c.isDestroyed()) return null;
    const hold = () => this.hold(c, run);
    if (this.shell.siteFreezes) await this.shell.siteFreezes.wake(c, hold);
    else hold();
    return c.isDestroyed() || this.held.get(c)?.run !== run.id ? null : c;
  }

  private askTab(profile: string, by: { run: string; agent: string } | null, event: (ask: string) => BrowserRunsEvent, place?: Placed): Promise<WebContents | null> {
    const ask = randomUUID();
    const after = Math.max(0, ...electronWebContents.getAllWebContents().map((w) => w.id));
    return new Promise((done) => {
      const timer = setTimeout(() => this.settle(ask, null), BROWSER_RUN_ASK_MS);
      this.asks.set(ask, { profile, after, ...(by ? { by } : {}), ...(place ? { place } : {}), timer, done });
      this.shell.emit("browser-runs", JSON.stringify(event(ask)));
    });
  }

  /** Ask the page who `place` is opened as: whoever is signed in there, or
   *  null for nobody — or for a page too old to be asked. */
  askPlace(run: TabRun, place: string): Promise<PlaceSession | null> {
    const ask = randomUUID();
    return new Promise((done) => {
      const settle = (who: PlaceSession | null) => {
        clearTimeout(timer);
        this.placeAsks.delete(ask);
        done(who);
      };
      const timer = setTimeout(() => settle(null), BROWSER_RUN_PLACE_MS);
      this.placeAsks.set(ask, settle);
      const ev: BrowserRunsEvent = { kind: "place", ask, run: run.id, agent: run.agent, place };
      this.shell.emit("browser-runs", JSON.stringify(ev));
    });
  }

  /** The page's answer to a `place` (`browserRuns.place`). */
  answerPlace(ask: string, who: PlaceSession | null): void {
    this.placeAsks.get(ask)?.(who);
  }

  /** `c` is about to go to a place. */
  place(c: WebContents, place: Placed): void {
    this.places.set(c, place);
  }

  /** Who the page at `url` in `c` is signed in as: its tab was opened on that
   *  very place, by a run or by an ask still waiting for it (a tab's first
   *  page starts before the page of tabs can answer with it). */
  placeFor(c: WebContents, url: string): PlaceSession | null {
    const had = this.places.get(c);
    if (had) return had.url === url ? had.who : null;
    for (const a of this.asks.values()) {
      if (a.place?.url !== url || c.id <= a.after || !this.siteOf(c, a.profile)) continue;
      this.places.set(c, a.place);
      return a.place.who;
    }
    return null;
  }

  /** `c` shows the place it was opened on. */
  placed(c: WebContents): boolean {
    return this.places.get(c)?.url === c.mainFrame.url;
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
    for (const settle of [...this.placeAsks.values()]) settle(null);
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
    return this.siteOf(c, a.profile) ? c : null;
  }

  /** A site tab of the page's, or of a Desk it draws, in `profile`'s session. */
  private siteOf(c: WebContents, profile: string): boolean {
    const host = c.hostWebContents;
    const page = this.shell.page;
    if (!host || !((page && host === page) || this.shell.desk?.hosts(host))) return false;
    return siteSessionOf(c.session)?.partition === sessionOfProfile(profile);
  }

  private hold(c: WebContents, run: TabRun): void {
    const h: Held = { run: run.id, ours: false, frames: new Map(), picks: run.state === "working", stops: new Map() };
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
   *  waits on the debugger, and no `Runtime.enable` (plan.ts `CDP_ALLOWED`).
   *  Asked of a page only once it has loaded: asked while a frame was coming
   *  in, Chromium never finished that frame, so the page loaded for ever and
   *  no script in the tab was answered again (12-28; a frame's answer had
   *  come, and detaching didn't free it). Nothing reads a page sooner:
   *  Electron holds scripts until it has loaded. */
  private followFrames(c: WebContents, h: Held): void {
    const attach = (session?: string) =>
      void c.debugger.sendCommand("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, session).catch((err: unknown) => log("browser run: frames not followed:", String(err)));
    const follow = (session?: string) => {
      if (h.picks) this.intercept(c, h, true, session);
      attach(session);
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
        h.stops.delete(params.sessionId as string);
      } else if (method === "Page.fileChooserOpened") {
        const input = typeof params.backendNodeId === "number" ? params.backendNodeId : undefined;
        const asked: FileAsk = { many: params.mode === "selectMultiple", input, session: session || undefined };
        if (h.waiting) h.waiting(asked);
        else this.unanswered(c);
      }
    };
    c.debugger.on("message", h.heard);
    c.debugger.once("detach", () => h.frames.clear());
    if (h.picks) this.intercept(c, h, true);
    if (!c.isLoading()) attach();
    else
      c.once("did-stop-loading", () => {
        if (this.held.get(c) === h && h.ours && !c.isDestroyed()) attach();
      });
  }

  /** While a run works in its tabs, a page there that asks for a file gets no
   *  dialog — it would come up over whatever the person is doing — and the
   *  run answers instead (`fileAsk`) — and a list or a picker stays shut
   *  (pickers.ts). While they are the person's, all of them open. */
  picks(run: string, on: boolean): void {
    for (const [c, h] of this.held) {
      if (h.run !== run || h.picks === on) continue;
      h.picks = on;
      if (c.isDestroyed() || !h.ours) continue;
      for (const session of [undefined, ...h.frames.values()]) this.intercept(c, h, on, session);
    }
  }

  private intercept(c: WebContents, h: Held, on: boolean, session?: string): void {
    const failed = (err: unknown) => log("browser run: file dialogs not taken:", String(err));
    // Said only to who has `Page` on.
    if (on) void c.debugger.sendCommand("Page.enable", {}, session).catch(failed);
    void c.debugger.sendCommand("Page.setInterceptFileChooserDialog", { enabled: on }, session).catch(failed);
    void this.stopPickers(c, h, on, session);
  }

  /** In the frames of a session, those there and those to come. */
  private async stopPickers(c: WebContents, h: Held, on: boolean, session?: string): Promise<void> {
    const tell = async (stop: boolean) =>
      ((await c.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: pickersScript(stop), worldName: PICKERS_WORLD, runImmediately: true }, session)) as { identifier?: string }).identifier;
    const forget = async (identifier: string | undefined) => {
      if (identifier !== undefined) await c.debugger.sendCommand("Page.removeScriptToEvaluateOnNewDocument", { identifier }, session);
    };
    const failed = (err: unknown) => void log("browser run: pickers not stopped:", String(err));
    if (on) {
      if (!h.stops.has(session)) h.stops.set(session, tell(true).catch((err: unknown) => (failed(err), undefined)));
      await h.stops.get(session);
      return;
    }
    const stop = h.stops.get(session);
    if (!stop) return;
    h.stops.delete(session);
    await stop.then(forget).then(() => tell(false)).then(forget).catch(failed);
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
    // Before the debugger goes, or the page's lists stay shut — unless the page
    // has stopped answering.
    const opened = Promise.all([...h.stops.keys()].map((session) => this.stopPickers(c, h, false, session)));
    const open = Promise.race([opened, new Promise((r) => setTimeout(r, LET_GO_MS))]);
    const gone = Promise.all([c.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: false }), open])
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
