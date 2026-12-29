// An agent's browser program, run by the shell (cap `browser-runs`, flag
// `browserRuns`). ops 12-12 「调研一下egolite是做了什么特别的工作 才能做到独
// 树一帜的浏览器连接效果」, then: no Spaces, the agent's tabs in your tab row,
// any site, your logins or a profile of its own. This is the desktop's part.
//
// An agent on this computer hands over its whole program once (door.ts) and
// gets back what it returned, what it logged and the pictures it took: one
// trip for the whole job, not one a step. The program runs in a page of
// its own (runner.ts) and works in tabs it opens: the page opens each in the
// background with the agent's face (tabs.ts), and the shell acts in them
// (pageApi.ts).
//
// The person says yes once per agent and profile, in the shell's own dialog,
// until the app quits (the `browser` connection's consent, a later step, keeps
// it and has the server name the agent). From the page they Stop a run, Take
// over its tabs and Hand them back; the program can ask for them to do a step
// (`browser.ask`: a passkey, a code), and waits until they're handed back.
//
// When the page stops listening every run stops: nobody shows the tabs.

import { randomUUID } from "node:crypto";
import { open as openFile, stat } from "node:fs/promises";
import { dialog, type WebContents } from "electron";

import { log } from "../log";
import { decideSiteNavigation } from "../policy";
import type { Shell } from "../shell";
import { DEFAULT_PROFILE, type BrowserRow, type BrowserRunState, type BrowserRunsEvent, type PlaceSession } from "../../shared/desktopHost.generated";
import { MAX_LOG_LINE } from "./channels";
import { Door, type DoorClient } from "./door";
import { Gate } from "./gate";
import { Keyboard } from "./keyboard";
import { PageApi } from "./pageApi";
import { callHelp, grantKey, leftOpen, LOAD_MS, MAX_LOG, MAX_RUNS, MAX_TABS, namesToo, OWN_PROFILE, ownProfileName, pickFiles, readOutcome, readRunCall, RunCallError, syntaxError, wrapProgram, type DoorRequest, type RunCall, type RunError } from "./plan";
import { PLACE_SAID, placeWay, saidUrl } from "./place";
import { Runner } from "./runner";
import { AgentTabs, type Placed } from "./tabs";

interface Run {
  id: string;
  agent: string;
  profile: string;
  /** What it was given to hand to sites: whole paths. */
  files: string[];
  client: DoorClient;
  runner: Runner | null;
  tabs: Set<WebContents>;
  state: BrowserRunState;
  why?: string;
  gate: Gate;
  timer: NodeJS.Timeout | null;
  logged: number;
  shots: number;
  /** Tabs its tabs opened, asked of the page and not here yet. */
  popups: number;
  /** When it last heard that a tab wasn't opened for it (`notOpened`). */
  refusedAt: number;
  /** The page has heard of it. */
  told: boolean;
  ended: boolean;
}

/** How often a program hears that a tab wasn't opened for it. */
const REFUSED_MS = 1_000;
/** How long a run that is done waits to hear which tabs its agent has. */
const LEFT_MS = 1_000;

type End = { ok: true; value: unknown } | { ok: false; error: RunError; message?: string };

/** A profile, as the dialog names it: "" for the default. */
export interface RunProfile {
  id: string;
  name: string;
}

export interface BrowserRunsOptions {
  /** The mafold home: where the door's key is written. */
  home: string;
  /** The app's data: where its socket is. */
  data: string;
  windows: boolean;
  /** The person's yes or no, in the shell's own dialog. */
  confirm: (agent: string, profile: RunProfile) => Promise<boolean>;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 2000);

/** Each is a file this app can read — asked before the site is: macOS may ask
 *  the person first (Downloads, Documents, the Desktop). */
async function readable(files: string[]): Promise<void> {
  for (const path of files) {
    try {
      if (!(await stat(path)).isFile()) throw new Error("not a file");
      await (await openFile(path, "r")).close();
    } catch (err) {
      throw new RunCallError("failed", `the app can't read ${path}: ${messageOf(err)}`);
    }
  }
}

/** Until the tab has landed somewhere (or `ms` went by). */
function landed(c: WebContents, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      if (!c.isDestroyed()) c.off("did-stop-loading", check);
      resolve();
    };
    const check = () => {
      if (c.isDestroyed() || (!c.isLoading() && c.getURL() !== "" && c.getURL() !== "about:blank")) done();
    };
    const timer = setTimeout(done, ms);
    c.on("did-stop-loading", check);
    check();
  });
}

/** The shell's own dialog: its words, not the page's (`frozen`). */
export function browserRunsConfirm(shell: Shell): (agent: string, profile: RunProfile) => Promise<boolean> {
  return async (agent, profile) => {
    const test = shell.cfg.test?.confirm;
    if (test) return test === "yes";
    const f = (k: string, vars?: Record<string, string>) => shell.strings.frozen(k, vars);
    shell.showWindow();
    const options = {
      type: "question" as const,
      message: f("desktop.browserRuns.ask", { agent: `@${agent}` }),
      detail: profile.id === OWN_PROFILE ? f("desktop.browserRuns.detailOwn", { profile: profile.name }) : profile.name ? f("desktop.browserRuns.detailProfilePlaces", { profile: profile.name }) : f("desktop.browserRuns.detailPlaces"),
      buttons: [f("desktop.browserRuns.allow"), f("desktop.browserRuns.deny")],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    };
    const win = shell.window;
    const r = await (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
    return r.response === 0;
  };
}

export class BrowserRuns {
  private readonly runs = new Map<string, Run>();
  private readonly allowed = new Set<string>();
  private readonly refused = new Set<string>();
  /** One question at a time. */
  private asking: Promise<unknown> = Promise.resolve();
  private readonly door: Door;
  private readonly tabs: AgentTabs;
  private readonly page: PageApi;
  private readonly keyboard = new Keyboard((c) => this.holds(c));
  private listening = false;

  constructor(
    private readonly shell: Shell,
    private readonly o: BrowserRunsOptions,
  ) {
    this.tabs = new AgentTabs(shell, (c) => {
      const run = this.runOf(c);
      if (run) this.log(run, `tab ${c.id}'s page asked for a file and got none: press what asks with tab.upload(target, file)`);
    });
    this.page = new PageApi(
      shell,
      (c) => this.tabs.frames(c),
      (c, ms) => this.tabs.fileAsk(c, ms),
      this.keyboard,
      (c) => this.clear(c),
      (c, text) => {
        const run = this.runOf(c);
        if (run) this.log(run, text);
      },
    );
    this.door = new Door({
      name: "browser",
      home: o.home,
      data: o.data,
      windows: o.windows,
      app: shell.version,
      request: (client, req) => this.request(client, req),
      gone: (client) => this.gone(client),
    });
  }

  /** Where the door's key is (tests). */
  get keyFile(): string {
    return this.door.keyFile;
  }

  /** A press may go ahead: the person has paused in their typing, and the run
   *  still has the tab — they may have stopped it or taken it over meanwhile. */
  private async clear(c: WebContents): Promise<void> {
    await this.keyboard.pause(c);
    const run = this.runOf(c);
    if (!run) throw new RunCallError(c.isDestroyed() ? "closed" : "ended");
    await run.gate.pass();
    if (run.ended) throw new RunCallError("ended");
  }

  /** A tab a run holds now (siteFreeze.ts). */
  holds(c: WebContents): boolean {
    return this.tabs.holds(c);
  }

  /** …and works in: what a page there would bring up goes to nobody
   *  (contextMenu.ts). */
  works(c: WebContents): boolean {
    return this.runOf(c)?.state === "working";
  }

  /** Who a site tab's page at `url` is signed in as, when a run opened the tab
   *  on that `mafold://` file or app (siteSignIn.ts). */
  placeFor(c: WebContents, url: string): PlaceSession | null {
    return this.tabs.placeFor(c, url);
  }

  /** …and that is what it shows now. */
  placed(c: WebContents): boolean {
    return this.tabs.placed(c);
  }

  /** A tab a run's tab opened (a link to a new tab, `window.open`): the
   *  run's too — in the background with the agent's face, in its profile —
   *  rather than the person's (12-20: the-internet's «Click Here» went to the
   *  person, and the program never saw it). False when no run holds `opener`,
   *  or it has all its tabs: then it is the person's, as any other. The
   *  program finds it in `browser.tabs()`. */
  popup(opener: WebContents, url: string): boolean {
    const run = this.runOf(opener);
    if (!run) return false;
    if (this.live(run).length + run.popups >= MAX_TABS) {
      this.notOpened(opener, url, `the run has its ${MAX_TABS} tabs already`);
      return false;
    }
    run.popups += 1;
    // A link in a file or app of ours to another is that one, as here; any
    // other site's is only a link.
    const way = this.tabs.placed(opener) ? placeWay(url, this.shell.cfg.webOrigin) : null;
    const place = way?.way === "place" ? this.place(run, way).catch(() => undefined) : Promise.resolve(undefined);
    void place
      .then((p) => this.tabs.open(run, p?.url ?? url, undefined, p))
      .then(async (c) => {
        if (!c) {
          this.log(run, `a tab opened ${url}, and the page didn't give it to the run`);
          return;
        }
        if (run.ended) return this.tabs.release(c);
        this.adopt(run, c);
        this.log(run, `tab ${opener.id} opened tab ${c.id}: ${saidUrl(url, this.shell.cfg.webOrigin)}`);
        await landed(c, LOAD_MS);
      })
      .finally(() => {
        run.popups -= 1;
      });
    return true;
  }

  /** A tab `opener`'s page tried to open isn't the run's: the program hears
   *  it, and why. Once a second at most: a page that doesn't stop would fill
   *  what the program may log. */
  notOpened(opener: WebContents, url: string, why: string): void {
    const run = this.runOf(opener);
    const now = Date.now();
    if (!run || now - run.refusedAt < REFUSED_MS) return;
    run.refusedAt = now;
    this.log(run, `tab ${opener.id} tried to open ${url}, and the run didn't get it: ${why}`);
  }

  /** The run that holds `c` now. */
  private runOf(c: WebContents): Run | undefined {
    return [...this.runs.values()].find((r) => !r.ended && r.tabs.has(c));
  }

  /** The page listens: the door opens, and the page hears how each run stands. */
  listen(): void {
    this.listening = true;
    void this.door
      .open()
      .then(() => {
        if (!this.listening) this.door.close();
      })
      .catch((err: unknown) => log("browser door not opened:", String(err)));
    for (const run of this.runs.values()) if (run.told) this.tell(run);
  }

  /** Nobody listens: the door closes and every run stops. */
  unlisten(): void {
    this.listening = false;
    this.door.close();
    this.tabs.dropAsks();
    for (const run of [...this.runs.values()]) this.end(run, { ok: false, error: "closed" });
  }

  // ── the page ──────────────────────────────────────────────────────────────

  /** `browserRuns.tab`: the page's answer to an `open`. */
  answer(ask: string, tab: number | null): void {
    this.tabs.answer(ask, tab);
  }

  /** `browserRuns.row`: the page's answer to a `row`. */
  answerRow(ask: string, row: BrowserRow): void {
    this.tabs.answerRow(ask, row);
  }

  /** `browserRuns.place`: the page's answer to a `place`. */
  answerPlace(ask: string, who: PlaceSession | null): void {
    this.tabs.answerPlace(ask, who);
  }

  /** `browserRuns.stop`. */
  stop(id: string): void {
    const run = this.runs.get(id);
    if (run) this.end(run, { ok: false, error: "stopped" });
  }

  /** `browserRuns.control`: Take over (`you`) or Hand back (`agent`). */
  control(id: string, to: "you" | "agent"): void {
    const run = this.runs.get(id);
    if (!run || run.ended || !run.runner) return;
    if (to === "you") {
      run.gate.shut();
      this.set(run, "yours");
    } else {
      this.set(run, "working");
      run.gate.open();
    }
  }

  // ── the door ──────────────────────────────────────────────────────────────

  private request(client: DoorClient, req: Exclude<DoorRequest, { op: "hello" }>): void {
    if (req.op === "stop") {
      const run = this.runs.get(req.run);
      if (run && run.client === client) this.end(run, { ok: false, error: "stopped" });
      return;
    }
    void this.start(client, req).catch((err: unknown) => log("browser run not started:", String(err)));
  }

  /** A connection went: its runs stop. */
  private gone(client: DoorClient): void {
    for (const run of [...this.runs.values()]) if (run.client === client) this.end(run, { ok: false, error: "stopped" });
  }

  private profile(id: string, agent: string): RunProfile | null {
    if (id === DEFAULT_PROFILE) return { id, name: "" };
    // Only named here: it is made once the person said yes (`start`).
    if (id === OWN_PROFILE) return this.shell.browserProfiles ? { id, name: ownProfileName(agent) } : null;
    const made = this.shell.browserProfiles?.madeProfile(id);
    return made ? { id, name: made.name } : null;
  }

  private async start(client: DoorClient, req: Extract<DoorRequest, { op: "run" }>): Promise<void> {
    if (this.runs.size >= MAX_RUNS) return client.send({ ev: "error", error: "busy", id: req.id });
    const profile = this.profile(req.profile, client.agent);
    if (!profile) return client.send({ ev: "error", error: "profile", id: req.id });
    const run: Run = {
      id: randomUUID(),
      agent: client.agent,
      profile: profile.id,
      files: req.files,
      client,
      runner: null,
      tabs: new Set(),
      state: "working",
      gate: new Gate(),
      timer: null,
      logged: 0,
      shots: 0,
      popups: 0,
      refusedAt: 0,
      told: false,
      ended: false,
    };
    this.runs.set(run.id, run);
    client.send({ ev: "run", id: req.id, run: run.id, files: run.files.length });
    const wrong = syntaxError(req.program);
    if (wrong) return this.end(run, { ok: false, error: "program", message: `SyntaxError: ${wrong}` });
    if (!(await this.ask(client.agent, profile))) return this.end(run, { ok: false, error: "denied" });
    if (run.ended) return;
    if (profile.id === OWN_PROFILE) {
      const own = await this.shell.browserProfiles?.agentProfile(client.agent, profile.name);
      if (!own) return this.end(run, { ok: false, error: "failed", message: "the app has no room for another profile: your owner can delete one in Settings ▸ Connections ▸ Browsers" });
      if (run.ended) return;
      run.profile = own;
    }
    run.timer = setTimeout(() => this.end(run, { ok: false, error: "timeout" }), req.timeout_ms);
    const runner = new Runner({
      call: (json) => this.call(run, json),
      log: (text) => this.log(run, text),
      gone: (why) => this.end(run, { ok: false, error: "crashed", message: why }),
    });
    run.runner = runner;
    this.tell(run);
    client.send({ ev: "state", run: run.id, state: run.state });
    log("browser run started");
    try {
      const outcome = readOutcome(await runner.run(wrapProgram(req.program)));
      if (outcome.ok) await this.sayLeft(run);
      this.end(run, outcome.ok ? outcome : { ok: false, error: "program", message: namesToo(outcome.message) });
    } catch (err) {
      this.end(run, { ok: false, error: "failed", message: messageOf(err) });
    }
  }

  /** A run that leaves a tab hears what its agent has open, so that its next
   *  takes one back or closes them (ops 12-22: ten tabs of one site, one a
   *  step). A page that doesn't say in time costs it no more than that. */
  private async sayLeft(run: Run): Promise<void> {
    if (run.ended || !this.live(run).length) return;
    const row = await this.row(run, undefined, LEFT_MS);
    const said = row && leftOpen(row.tabs, run.agent);
    if (said) this.log(run, said);
  }

  /** Yes once per agent and profile, until the app quits; a no stands as long. */
  private ask(agent: string, profile: RunProfile): Promise<boolean> {
    const key = grantKey(agent, profile.id);
    if (this.allowed.has(key)) return Promise.resolve(true);
    if (this.refused.has(key)) return Promise.resolve(false);
    const answer = this.asking.then(async () => {
      if (this.allowed.has(key)) return true;
      if (this.refused.has(key)) return false;
      const yes = await this.o.confirm(agent, profile).catch(() => false);
      (yes ? this.allowed : this.refused).add(key);
      log("browser runs:", yes ? "allowed" : "refused", agent);
      return yes;
    });
    this.asking = answer.catch(() => undefined);
    return answer;
  }

  private end(run: Run, how: End): void {
    if (run.ended) return;
    run.ended = true;
    if (run.timer) clearTimeout(run.timer);
    run.runner?.close();
    run.gate.open();
    for (const c of run.tabs) this.tabs.release(c);
    this.runs.delete(run.id);
    run.state = how.ok ? "done" : how.error === "stopped" || how.error === "closed" ? "stopped" : "failed";
    run.why = undefined;
    if (run.told) this.tell(run);
    run.client.send(how.ok ? { ev: "done", run: run.id, ok: true, value: how.value } : { ev: "done", run: run.id, ok: false, error: how.error, ...(how.message ? { message: how.message } : {}) });
    log(`browser run ${how.ok ? "done" : how.error}`);
  }

  private set(run: Run, state: BrowserRunState, why?: string): void {
    run.state = state;
    run.why = why || undefined;
    this.tabs.picks(run.id, state === "working");
    this.tell(run);
    run.client.send({ ev: "state", run: run.id, state, ...(run.why ? { why: run.why } : {}) });
  }

  /** The page hears how a run stands, and which its tabs are. */
  private tell(run: Run): void {
    run.told = true;
    const ev: BrowserRunsEvent = {
      kind: "state",
      run: run.id,
      agent: run.agent,
      profile: run.profile,
      state: run.state,
      ...(run.why ? { why: run.why } : {}),
      tabs: this.live(run).map((c) => c.id),
    };
    this.shell.emit("browser-runs", JSON.stringify(ev));
  }

  /** A tab the page gave the run is one of its tabs, until it goes. */
  private adopt(run: Run, c: WebContents): void {
    run.tabs.add(c);
    c.once("destroyed", () => {
      run.tabs.delete(c);
      if (!run.ended) this.tell(run);
    });
    this.tell(run);
  }

  private live(run: Run): WebContents[] {
    return [...run.tabs].filter((c) => !c.isDestroyed());
  }

  private log(run: Run, text: string): void {
    if (run.ended || run.logged >= MAX_LOG) return;
    const line = text.slice(0, MAX_LOG_LINE);
    run.logged += line.length;
    run.client.send({ ev: "log", run: run.id, text: line });
  }

  // ── the program ───────────────────────────────────────────────────────────

  private async call(run: Run, json: unknown): Promise<string> {
    if (run.ended) return JSON.stringify({ error: "ended" });
    const call = readRunCall(json);
    if (!call) return JSON.stringify({ error: "call", message: callHelp(json) });
    try {
      const value = await this.perform(run, call);
      return run.ended ? JSON.stringify({ error: "ended" }) : JSON.stringify({ value: value ?? null });
    } catch (err) {
      if (err instanceof RunCallError) return JSON.stringify({ error: err.code, message: err.message });
      log("browser run call failed:", call.op, String(err));
      return JSON.stringify({ error: "failed", message: messageOf(err) });
    }
  }

  /** The tabs open in the app, a place of ours by its `mafold://` address. */
  private async row(run: Run, close?: string[], ms?: number): Promise<BrowserRow | null> {
    const row = await this.tabs.row(run, close, ms);
    return row && { ...row, tabs: row.tabs.map((t) => ({ ...t, url: saidUrl(t.url, this.shell.cfg.webOrigin) })) };
  }

  /** Where `raw` goes: a site's address as it is, a place's to its page. */
  private async way(run: Run, raw: string): Promise<{ url: string; place?: Placed }> {
    const way = placeWay(raw, this.shell.cfg.webOrigin);
    if (way?.way === "no") throw new RunCallError("refused", way.why);
    if (way?.way === "place") {
      const place = await this.place(run, way);
      return { url: place.url, place };
    }
    const url = way?.url ?? raw;
    if (decideSiteNavigation(url) !== "allow") throw new RunCallError("refused", `a tab doesn't go to ${raw}`);
    return { url };
  }

  /** A place as the run opens it: the person's, so not in a profile of the
   *  agent's own, which is nobody's. */
  private async place(run: Run, way: { address: string; url: string }): Promise<Placed> {
    if (this.shell.browserProfiles?.agentsOwn(run.profile)) throw new RunCallError("refused", "a profile of your own isn't signed in to Mafold: open a mafold:// address in your owner's, --profile default");
    const who = await this.tabs.askPlace(run, way.address);
    if (!who) throw new RunCallError("refused", "the app's page doesn't open mafold:// addresses for an agent: it is older than this, or signed out");
    return { url: way.url, who };
  }

  /** Until a place's page has drawn it. One that can't throws. */
  private async drawn(c: WebContents): Promise<void> {
    const said = PLACE_SAID[await this.page.placeSaid(c, LOAD_MS)];
    if (said) throw new RunCallError(said.code, said.why);
    await this.page.placeDrawn(c);
  }

  /** A tab an earlier run of this agent's left, the run's again — or one the
   *  run has already, as it is (12-23: a program that took the tab it was
   *  working in from the row heard «a run has that tab now», of itself). */
  private async resume(run: Run, id: string): Promise<number> {
    const t = (await this.row(run))?.tabs.find((x) => x.id === id);
    if (!t) throw new RunCallError("closed", `no tab open is called "${id}": browser.row() says which are`);
    if (t.by !== run.agent) throw new RunCallError("refused", "that tab isn't one you opened: open its address in a tab of your own with browser.open(url)");
    if (!t.busy && this.live(run).length >= MAX_TABS) throw new RunCallError("tabs", `a run has ${MAX_TABS} tabs at most`);
    // In a run now: the page knows which, and answers only for its own.
    const { place } = placeWay(t.url, this.shell.cfg.webOrigin)?.way === "place" ? await this.way(run, t.url) : {};
    const c = await this.tabs.resume(run, id, place);
    if (c && run.tabs.has(c)) return c.id;
    if (!c && t.busy) throw new RunCallError("refused", "another run of yours has that tab now: wait for it to end, or browser.open(url) a tab of your own");
    if (!c) throw new RunCallError("tab", `that tab can't be taken back (it is in another profile, or your owner has loaded it again since): browser.open(${JSON.stringify(t.url)}) opens its page again`);
    if (run.ended) {
      this.tabs.release(c);
      throw new RunCallError("ended");
    }
    this.adopt(run, c);
    await landed(c, LOAD_MS);
    if (place) await this.drawn(c);
    return c.id;
  }

  /** What a call answers, a place of ours by its `mafold://` address. */
  private async perform(run: Run, call: RunCall): Promise<unknown> {
    const value = await this.act(run, call);
    const o = value as { url?: unknown } | null | undefined;
    return o && typeof o === "object" && typeof o.url === "string" ? { ...o, url: saidUrl(o.url, this.shell.cfg.webOrigin) } : value;
  }

  private async act(run: Run, call: RunCall): Promise<unknown> {
    if (call.op === "ask") {
      run.gate.shut();
      this.set(run, "needs-you", call.why);
      await run.gate.pass();
      return null;
    }
    if (call.op === "tabs") return this.live(run).map((c) => c.id);
    // While the person has its tabs, it waits.
    await run.gate.pass();
    if (run.ended) throw new RunCallError("ended");
    if (call.op === "row") {
      const row = await this.row(run, call.close);
      if (!row) throw new RunCallError("tab", "the page didn't say which tabs are open: the app's page may be older than this");
      return row;
    }
    if (call.op === "open") {
      if (this.live(run).length >= MAX_TABS) throw new RunCallError("tabs", `a run has ${MAX_TABS} tabs at most`);
      const { url, place } = await this.way(run, call.url);
      const c = await this.tabs.open(run, url, call.stack, place);
      if (!c) throw new RunCallError("tab", "the page didn't open a tab: the tab row may be full (40 sites at most), browser.row() says what is open and browser.close() makes room");
      if (run.ended) {
        this.tabs.release(c);
        throw new RunCallError("ended");
      }
      this.adopt(run, c);
      await landed(c, LOAD_MS);
      if (place) {
        try {
          await this.drawn(c);
        } catch (err) {
          // The program has no name for this tab: it goes with the call.
          this.closeTab(run, c);
          throw err;
        }
      }
      return c.id;
    }
    if (call.op === "resume") return this.resume(run, call.id);
    const c = this.live(run).find((t) => t.id === call.tab);
    if (!c) throw new RunCallError("closed", "that tab is gone");
    switch (call.op) {
      case "goto": {
        const { url, place } = await this.way(run, call.url);
        if (place) this.tabs.place(c, place);
        const at = await this.page.goto(c, url);
        if (!place) return at;
        await this.drawn(c);
        return { url: at.url, title: c.getTitle() };
      }
      case "look":
        return this.page.look(c);
      case "read":
        return this.page.read(c);
      case "click":
        return this.page.click(c, call.target);
      case "fill":
        return this.page.fill(c, call.target, call.text);
      case "select":
        return this.page.select(c, call.target, call.option);
      case "upload": {
        const files = pickFiles(run.files, call.files);
        await readable(files);
        return this.page.upload(c, call.target, files);
      }
      case "type":
        return this.page.type(c, call.text);
      case "key":
        return this.page.key(c, call.key);
      case "scroll":
        return this.page.scroll(c, call.by);
      case "wait":
        return this.page.wait(c, call.ms, call.text);
      case "cdp":
        return this.page.cdp(c, call.method, call.params);
      case "shot": {
        const s = await this.page.shot(c);
        run.shots += 1;
        const name = call.name || `shot-${run.shots}`;
        run.client.send({ ev: "shot", run: run.id, name, jpeg: s.jpeg });
        return { name, w: s.w, h: s.h };
      }
      case "close":
        this.closeTab(run, c);
        return null;
    }
  }

  private closeTab(run: Run, c: WebContents): void {
    run.tabs.delete(c);
    this.tabs.close(run.id, c);
    this.tell(run);
  }
}
