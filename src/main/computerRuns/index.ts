// An agent's computer run, by the shell (cap `computer-runs`, flag
// `computerRuns`; ops 12-24: computer use whatever the model, as Mafold's
// browser is). An agent hands over its whole program once (the same door as a
// browser run's, under a key of its own), and it works in the apps the person
// allowed: `computer.open("Notes")`, then look, click, type, keys and
// pictures in that app's windows, in the background, while the person goes on
// in theirs.
//
// The person says yes once per agent and app, in the shell's own dialog,
// until Mafold quits. Password managers, the system's settings and questions,
// and Mafold itself are never lent; a terminal is seen and not touched
// (plan.ts `appRule`). While a run has an app the bar at the top of the
// screen says who works where, with Take over / Hand back and Stop.
//
// The program runs where a browser run's does (browserRuns/runner.ts): a
// sandboxed page with no network. What works the windows is the driver
// (driver.ts), a program of its own that lives as long as the run.

import { randomUUID } from "node:crypto";
import { dialog } from "electron";

import { MAX_LOG_LINE } from "../browserRuns/channels";
import { Door, type DoorClient } from "../browserRuns/door";
import { Gate } from "../browserRuns/gate";
import { grantKey, MAX_LOG, readOutcome, RunCallError, syntaxError, type DoorRequest, type RunError } from "../browserRuns/plan";
import { Runner } from "../browserRuns/runner";
import { log } from "../log";
import type { Shell } from "../shell";
import type { BrowserRunState, ComputerRunFace, ComputerRunsEvent } from "../../shared/desktopHost.generated";
import { grantsOf, openGrant, type Grants } from "./access";
import { Driver } from "./driver";
import type { ComputerAct } from "./pages";
import {
  appRule, byWords, computerCallHelp, computerNamesToo, MAX_APPS, MAX_COMPUTER_RUNS, MAX_ITEMS, pickApp, pickWindow, readApps, readComputerCall, readDone, readLook, readWindows, wrapComputerProgram,
  type Answer, type AppInfo, type AppRule, type AppWindow, type ComputerCall, type Ref, type Target,
} from "./plan";
import { AccessPanel, Bar } from "./windows";

/** An app a run opened, and what it last read of it. */
interface OpenApp {
  info: AppInfo;
  rule: AppRule;
  pid: number;
  /** The last look: which window, and what its refs stand for. */
  seen: { window: number; refs: Map<string, Ref> } | null;
}

interface Run {
  id: string;
  agent: string;
  client: DoorClient;
  runner: Runner | null;
  driver: Driver | null;
  apps: Map<string, OpenApp>;
  /** The app the bar names: the one it worked in last. */
  at: OpenApp | null;
  state: BrowserRunState;
  why?: string;
  gate: Gate;
  timer: NodeJS.Timeout | null;
  logged: number;
  shots: number;
  told: boolean;
  ended: boolean;
}

type End = { ok: true; value: unknown } | { ok: false; error: RunError; message?: string };

export interface ComputerRunsOptions {
  /** The mafold home: where the door's key is written. */
  home: string;
  /** The app's data: where its socket is, and what the driver keeps. */
  data: string;
  /** The driver's binary. */
  exe: string;
  /** The person's yes or no, in the shell's own dialog. */
  confirm: (agent: string, app: AppInfo, rule: AppRule) => Promise<boolean>;
}

/** A page that reloads listens again in a moment: its runs go on. */
const GRACE_MS = 15_000;
/** How long an app has to show a window once opened. */
const WINDOW_MS = 8_000;
/** How often the settings are asked about while the panel is up. */
const GRANT_MS = 1_500;

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 2000);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The shell's own dialog: its words, not the page's (`frozen`). */
export function computerRunsConfirm(shell: Shell): ComputerRunsOptions["confirm"] {
  return async (agent, app, rule) => {
    const test = shell.cfg.test?.confirm;
    if (test) return test === "yes";
    const f = (k: string, vars?: Record<string, string>) => shell.strings.frozen(k, vars);
    shell.showWindow();
    const options = {
      type: "question" as const,
      message: f("desktop.computerRuns.ask", { agent: `@${agent}`, app: app.name }),
      detail: f(rule === "look" ? "desktop.computerRuns.detailLook" : "desktop.computerRuns.detail", { app: app.name }),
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

export class ComputerRuns {
  private readonly runs = new Map<string, Run>();
  private readonly allowed = new Set<string>();
  private readonly refused = new Set<string>();
  private readonly faces = new Map<string, ComputerRunFace>();
  /** One question at a time. */
  private asking: Promise<unknown> = Promise.resolve();
  private readonly door: Door;
  private readonly bar: Bar;
  private listening = false;
  private leaving: NodeJS.Timeout | null = null;

  constructor(
    private readonly shell: Shell,
    private readonly o: ComputerRunsOptions,
  ) {
    this.bar = new Bar((a) => this.press(a));
    this.door = new Door({
      name: "computer",
      home: o.home,
      data: o.data,
      windows: process.platform === "win32",
      app: shell.version,
      request: (client, req) => this.request(client, req),
      gone: (client) => {
        for (const run of [...this.runs.values()]) if (run.client === client) this.end(run, { ok: false, error: "stopped" });
      },
    });
  }

  /** The page listens (the flag is on): the door opens. */
  listen(): void {
    this.listening = true;
    if (this.leaving) clearTimeout(this.leaving);
    this.leaving = null;
    void this.door
      .open()
      .then(() => {
        if (!this.listening) this.door.close();
      })
      .catch((err: unknown) => log("computer door not opened:", String(err)));
    for (const run of this.runs.values()) if (run.told) this.tell(run);
  }

  /** Nobody listens: unless it does again in a moment (a page that reloaded),
   *  the door closes and every run stops. `now`: the app quits. */
  unlisten(now = false): void {
    if (this.leaving) clearTimeout(this.leaving);
    this.leaving = null;
    const leave = () => {
      this.leaving = null;
      this.listening = false;
      this.door.close();
      for (const run of [...this.runs.values()]) this.end(run, { ok: false, error: "closed" });
    };
    if (now || !this.runs.size) leave();
    else this.leaving = setTimeout(leave, GRACE_MS);
  }

  /** The page says what an agent looks like, for the bar. */
  face(agent: string, face: ComputerRunFace): void {
    this.faces.set(agent, face);
    for (const run of this.runs.values()) if (run.agent === agent) this.drawBar(run);
  }

  // ── the bar ───────────────────────────────────────────────────────────────

  private press(a: ComputerAct): void {
    const run = [...this.runs.values()].find((r) => !r.ended && r.at);
    if (!run) return;
    if (a === "stop") this.end(run, { ok: false, error: "stopped" });
    else if (a === "take") {
      run.gate.shut();
      this.set(run, "yours");
    } else if (a === "hand") {
      this.set(run, "working");
      run.gate.open();
    }
  }

  private drawBar(run: Run): void {
    if (run.ended || !run.at) return;
    const t = (k: string, vars?: Record<string, string>) => this.shell.strings.t(`desktop.computerRuns.${k}`, vars);
    const face = this.faces.get(run.agent);
    const name = face?.name || run.agent.slice(run.agent.indexOf(":") + 1);
    const app = run.at.info.name;
    const who = run.state === "yours" ? "you" : run.state === "needs-you" ? "asked" : "agent";
    this.bar.show({
      name,
      bold: who === "you" ? app : name,
      image: face?.image ?? "",
      accent: face?.accent ?? "",
      onAccent: face?.onAccent ?? "",
      who,
      words: who === "you" ? t("yours", { name, app }) : who === "asked" ? t("needsYou", { name, why: run.why || t("aStep") }) : t("working", { name, app }),
      take: t("takeOver"),
      hand: t("handBack"),
      stop: t("stop"),
    });
  }

  // ── the door ──────────────────────────────────────────────────────────────

  private request(client: DoorClient, req: Exclude<DoorRequest, { op: "hello" }>): void {
    if (req.op === "stop") {
      const run = this.runs.get(req.run);
      if (run && run.client === client) this.end(run, { ok: false, error: "stopped" });
      return;
    }
    void this.start(client, req).catch((err: unknown) => log("computer run not started:", String(err)));
  }

  private async start(client: DoorClient, req: Extract<DoorRequest, { op: "run" }>): Promise<void> {
    if (this.runs.size >= MAX_COMPUTER_RUNS) return client.send({ ev: "error", error: "busy", id: req.id });
    const run: Run = { id: randomUUID(), agent: client.agent, client, runner: null, driver: null, apps: new Map(), at: null, state: "working", gate: new Gate(), timer: null, logged: 0, shots: 0, told: false, ended: false };
    this.runs.set(run.id, run);
    client.send({ ev: "run", id: req.id, run: run.id, files: 0 });
    const wrong = syntaxError(req.program, wrapComputerProgram);
    if (wrong) return this.end(run, { ok: false, error: "program", message: `SyntaxError: ${wrong}` });
    run.timer = setTimeout(() => this.end(run, { ok: false, error: "timeout" }), req.timeout_ms);
    const runner = new Runner({
      call: (json) => this.call(run, json),
      log: (text) => this.log(run, text),
      gone: (why) => this.end(run, { ok: false, error: "crashed", message: why }),
    });
    run.runner = runner;
    this.tell(run);
    client.send({ ev: "state", run: run.id, state: run.state });
    log("computer run started");
    try {
      const outcome = readOutcome(await runner.run(wrapComputerProgram(req.program)));
      this.end(run, outcome.ok ? outcome : outcome.code === "denied" ? { ok: false, error: "denied", message: outcome.message } : { ok: false, error: "program", message: computerNamesToo(outcome.message) });
    } catch (err) {
      this.end(run, { ok: false, error: "failed", message: messageOf(err) });
    }
  }

  private end(run: Run, how: End): void {
    if (run.ended) return;
    run.ended = true;
    if (run.timer) clearTimeout(run.timer);
    // The driver first: what it was about to press isn't pressed.
    run.driver?.stop();
    run.runner?.close();
    run.gate.open();
    this.runs.delete(run.id);
    if (run.at) this.bar.close();
    run.state = how.ok ? "done" : how.error === "stopped" || how.error === "closed" ? "stopped" : "failed";
    run.why = undefined;
    if (run.told) this.tell(run);
    run.client.send(how.ok ? { ev: "done", run: run.id, ok: true, value: how.value } : { ev: "done", run: run.id, ok: false, error: how.error, ...(how.message ? { message: how.message } : {}) });
    log(`computer run ${how.ok ? "done" : how.error}`);
  }

  private set(run: Run, state: BrowserRunState, why?: string): void {
    if (run.ended) return;
    run.state = state;
    run.why = why || undefined;
    this.tell(run);
    this.drawBar(run);
    run.client.send({ ev: "state", run: run.id, state, ...(run.why ? { why: run.why } : {}) });
  }

  private tell(run: Run): void {
    run.told = true;
    const ev: ComputerRunsEvent = { run: run.id, agent: run.agent, app: run.at?.info.name ?? "", state: run.state, ...(run.why ? { why: run.why } : {}) };
    this.shell.emit("computer-runs", JSON.stringify(ev));
  }

  private log(run: Run, text: string): void {
    if (run.ended || run.logged >= MAX_LOG) return;
    const line = text.slice(0, MAX_LOG_LINE);
    run.logged += line.length;
    run.client.send({ ev: "log", run: run.id, text: line });
  }

  // ── what a run needs first ────────────────────────────────────────────────

  /** Yes once per agent and app, until Mafold quits; a no stands as long. */
  private ask(agent: string, app: AppInfo, rule: AppRule): Promise<boolean> {
    const key = grantKey(agent, app.id);
    const known = () => (this.allowed.has(key) ? true : this.refused.has(key) ? false : null);
    const now = known();
    if (now !== null) return Promise.resolve(now);
    const answer = this.asking.then(async () => {
      const said = known();
      if (said !== null) return said;
      const yes = await this.o.confirm(agent, app, rule).catch(() => false);
      (yes ? this.allowed : this.refused).add(key);
      log("computer runs:", yes ? "allowed" : "refused", agent, app.id);
      return yes;
    });
    this.asking = answer.catch(() => undefined);
    return answer;
  }

  private newDriver(run: Run): Driver {
    return new Driver({ exe: this.o.exe, home: `${this.o.data}/computer-driver`, session: `mafold-${run.id}` });
  }

  /** The run's driver, started once. */
  private async driver(run: Run): Promise<Driver> {
    if (run.driver) return run.driver;
    const d = this.newDriver(run);
    run.driver = d;
    try {
      await d.start();
    } catch (err) {
      run.driver = null;
      throw err;
    }
    if (run.ended) {
      d.stop();
      throw new RunCallError("ended");
    }
    return d;
  }

  /** Both macOS settings on, asked for in the panel where they aren't. */
  private async access(run: Run): Promise<void> {
    let grants = await grantsOf(await this.driver(run));
    if (grants.accessibility && grants.screen) return;
    let cancelled = false;
    const panel = new AccessPanel((a) => {
      if (a === "cancel") cancelled = true;
      else if (a === "accessibility" || a === "screen") void openGrant(a);
    });
    const draw = (g: Grants) => {
      const t = (k: string) => this.shell.strings.t(`desktop.computerRuns.access.${k}`);
      panel.show({
        ...g,
        words: {
          title: t("title"), body: t("body"), accessibility: t("accessibility"), accessibilityWhy: t("accessibilityWhy"), screen: t("screen"), screenWhy: t("screenWhy"),
          turnOn: t("turnOn"), on: t("on"), later: t("later"), cancel: t("cancel"),
        },
      });
    };
    this.set(run, "needs-you", "turn on Accessibility and Screen Recording for Mafold in System Settings");
    try {
      while (!(grants.accessibility && grants.screen)) {
        draw(grants);
        await sleep(GRANT_MS);
        if (run.ended) throw new RunCallError("ended");
        if (cancelled) throw new RunCallError("denied", "your owner didn't turn on the macOS settings this needs");
        run.driver?.stop();
        run.driver = null;
        grants = await grantsOf(await this.driver(run));
      }
    } finally {
      panel.close();
    }
    this.set(run, "working");
  }

  // ── the program ───────────────────────────────────────────────────────────

  private async call(run: Run, json: unknown): Promise<string> {
    if (run.ended) return JSON.stringify({ error: "ended" });
    const call = readComputerCall(json);
    if (!call) return JSON.stringify({ error: "call", message: computerCallHelp(json) });
    try {
      const value = await this.perform(run, call);
      return run.ended ? JSON.stringify({ error: "ended" }) : JSON.stringify({ value: value ?? null });
    } catch (err) {
      if (run.ended) return JSON.stringify({ error: "ended" });
      if (err instanceof RunCallError) return JSON.stringify({ error: err.code, message: err.message });
      log("computer run call failed:", call.op, String(err));
      return JSON.stringify({ error: "failed", message: messageOf(err) });
    }
  }

  private async perform(run: Run, call: ComputerCall): Promise<unknown> {
    if (call.op === "ask") {
      if (!run.at) throw new RunCallError("call", "open the app first: computer.ask(why) hands it to your owner");
      run.gate.shut();
      this.set(run, "needs-you", call.why);
      await run.gate.pass();
      return null;
    }
    // While the person has the app, it waits.
    await run.gate.pass();
    if (run.ended) throw new RunCallError("ended");
    if (call.op === "apps") return readApps((await (await this.driver(run)).call("list_apps")).data).map((a) => ({ ...a, use: appRule(a.id) }));
    if (call.op === "open") return this.open(run, call.name);
    const app = run.apps.get(call.app);
    if (!app) throw new RunCallError("missing", "open the app first: computer.open(name)");
    if (run.at !== app) {
      run.at = app;
      this.tell(run);
      this.drawBar(run);
    }
    const d = await this.driver(run);
    const windows = readWindows((await d.call("list_windows", { pid: app.pid })).data);
    if (call.op === "windows") return windows.map(({ pid: _pid, z: _z, ...w }) => w);
    const win = pickWindow(windows, call.window, app.info.name);
    if (call.op === "look") return this.look(d, app, win, call.find);
    if (call.op === "shot") return this.shot(run, d, win, call.name);
    if (app.rule === "look") throw new RunCallError("refused", `${app.info.name} is only for looking at: what is typed there runs as your owner. Run commands with your own tools`);
    return this.act(run, d, app, win, call);
  }

  private async open(run: Run, name: string): Promise<{ id: string; name: string }> {
    const info = pickApp(readApps((await (await this.driver(run)).call("list_apps")).data), name);
    const rule = appRule(info.id);
    if (rule === "no") throw new RunCallError("refused", `${info.name} is never lent to an agent: ask your owner to do that part, computer.ask(why)`);
    if (!run.apps.has(info.id) && run.apps.size >= MAX_APPS) throw new RunCallError("refused", `a run has ${MAX_APPS} apps at most`);
    if (!(await this.ask(run.agent, info, rule))) throw new RunCallError("denied", `your owner said no to ${info.name}`);
    if (run.ended) throw new RunCallError("ended");
    await this.access(run);
    const d = await this.driver(run);
    // Opened behind what the person has in front; one that runs already stays as it is.
    const opened = await d.call("launch_app", { bundle_id: info.id });
    const pid = opened.data.pid;
    if (typeof pid !== "number" || pid <= 0) throw new RunCallError("failed", `${info.name} didn't open: ${opened.text.slice(0, 400)}`);
    const app: OpenApp = { info, rule, pid, seen: null };
    run.apps.set(info.id, app);
    run.at = app;
    this.tell(run);
    this.drawBar(run);
    const until = Date.now() + WINDOW_MS;
    while (!readWindows((await d.call("list_windows", { pid })).data).length && Date.now() < until && !run.ended) await sleep(250);
    return { id: info.id, name: info.name };
  }

  private async look(d: Driver, app: OpenApp, win: AppWindow, find?: string): Promise<unknown> {
    const a = await d.call("get_window_state", { pid: win.pid, window_id: win.id, include_screenshot: true, screenshot_format: "jpeg", max_elements: MAX_ITEMS, ...(find ? { query: find } : null) });
    const { look, refs } = readLook(a.data, win.title);
    app.seen = { window: win.id, refs };
    return { window: win.id, ...look };
  }

  private async shot(run: Run, d: Driver, win: AppWindow, called: string): Promise<unknown> {
    const a = await d.call("get_window_state", { pid: win.pid, window_id: win.id, include_screenshot: true, include_accessibility_tree: false, screenshot_format: "jpeg" });
    if (!a.picture) throw new RunCallError("failed", `no picture of the window: ${a.text.slice(0, 400) || "the driver gave none"}`);
    run.shots += 1;
    const name = called || `shot-${run.shots}`;
    run.client.send({ ev: "shot", run: run.id, name, jpeg: a.picture });
    return { name, window: win.id, w: Number(a.data.screenshot_width) || 0, h: Number(a.data.screenshot_height) || 0 };
  }

  /** What a target is for the driver: a thing of the last look, or a point of
   *  the last picture. Never a password field. */
  private async aim(d: Driver, app: OpenApp, win: AppWindow, t: Target): Promise<Record<string, unknown>> {
    if ("x" in t) return { x: t.x, y: t.y };
    if (app.seen?.window !== win.id) {
      if ("ref" in t) throw new RunCallError("missing", "look at this window first: a ref is of its last app.look()");
      await this.look(d, app, win);
    }
    const refs = app.seen!.refs;
    const ref = "ref" in t ? refs.get(t.ref) : byWords(refs, t.words);
    if (!ref) throw new RunCallError("missing", `the last look has no ${"ref" in t ? t.ref : t.words}: app.look() again`);
    if (ref.secret) throw new RunCallError("password", "that is a password field: only your owner types there, computer.ask(why)");
    return { element_token: ref.token };
  }

  /** Keys sent to a window with a password field in it could land there: such
   *  a window takes them only into a field named by its ref. Read apart, so
   *  the program's own refs stay good. */
  private async noSecrets(run: Run, d: Driver, win: AppWindow): Promise<void> {
    let a: Answer;
    try {
      a = await d.call("get_window_state", { pid: win.pid, window_id: win.id, include_screenshot: false, max_elements: 2000 }, { session: `mafold-${run.id}-check` });
    } catch {
      return; // a window that says nothing of itself has nothing to go by
    }
    if ([...readLook(a.data, "").refs.values()].some((r) => r.secret))
      throw new RunCallError("password", "this window has a password field: say which field you mean by its ref, app.type(text, {at: \"e12\"}), and never the password's");
  }

  private async act(run: Run, d: Driver, app: OpenApp, win: AppWindow, call: Exclude<ComputerCall, { op: "apps" | "open" | "ask" | "windows" | "look" | "shot" }>): Promise<unknown> {
    const at = call.op === "click" || call.op === "fill" ? call.target : call.at;
    const named = at ? await this.aim(d, app, win, at) : {};
    // A token carries its window; a point and the keyboard need it said.
    const on = { pid: win.pid, window_id: win.id, ...named, ...(call.front ? { delivery_mode: "foreground" } : null) };
    const types = call.op === "type" || (call.op === "key" && (!call.keys.some((k) => k === "cmd" || k === "ctrl") || call.keys.at(-1) === "v"));
    if (types && !("element_token" in named)) await this.noSecrets(run, d, win);
    // The person may have taken it while this was being read.
    await run.gate.pass();
    if (run.ended) throw new RunCallError("ended");
    switch (call.op) {
      case "click":
        return readDone(await d.call("click", { ...on, ...(call.button === "right" ? { button: "right" } : null), ...(call.count > 1 ? { count: call.count } : null) }));
      case "type":
        return readDone(await d.call("type_text", { ...on, text: call.text }));
      case "fill": {
        if (!("element_token" in named)) throw new RunCallError("call", "app.fill(target, text) needs a field by its ref or its words: for a point, app.click({x, y}) then app.type(text)");
        return readDone(await d.call("set_value", { window_id: win.id, element_token: named.element_token, value: call.text }));
      }
      case "key":
        return readDone(await (call.keys.length === 1 ? d.call("press_key", { ...on, key: call.keys[0] }) : d.call("hotkey", { ...on, keys: call.keys })));
      case "scroll":
        return readDone(await d.call("scroll", { ...on, direction: call.by > 0 ? "down" : "up", amount: Math.abs(call.by) }));
    }
  }
}
