// An agent's computer run, by the shell (cap `computer-runs`, flag
// `computerRuns`; ops 12-24: computer use whatever the model, as Mafold's
// browser is). An agent hands over its whole program once (the same door as a
// browser run's, under a key of its own), and it works in the apps the person
// allowed: `computer.open("Notes")`, then look, click, type, keys and
// pictures in that app's windows, in the background, while the person goes on
// in theirs.
//
// The person says yes once per agent and app, in the bar at the top of their
// screen, which takes neither the front nor the keyboard (ops 12-30); it is
// kept, and taken back from Mafold's icon in the menu bar (allowed.ts).
// Password managers, the system's settings and questions, and Mafold itself
// are never lent; a terminal is seen and not touched (plan.ts `appRule`).
// Each run works on a screen no monitor shows (screens.ts): the icon says who
// works where, with Take over and Stop; the bar is there when the person has
// the app, or is asked something.
//
// The person comes first (hands.ts): a press, a scroll or a key of theirs in
// the app the run is in is Take over, and Escape twice there is Stop; what
// they do in other apps is nothing to it. A press that sends, pays or deletes
// waits for their yes, each time, whatever they allowed before (care.ts).
//
// The program runs where a browser run's does (browserRuns/runner.ts): a
// sandboxed page with no network. What works the windows is the driver
// (driver.ts), a program of its own that lives as long as there are runs.

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { nativeImage, powerMonitor, screen } from "electron";

import { MAX_LOG_LINE } from "../browserRuns/channels";
import { Door, type DoorClient } from "../browserRuns/door";
import { Gate } from "../browserRuns/gate";
import { grantKey, MAX_LOG, readOutcome, RunCallError, syntaxError, type DoorRequest, type RunError } from "../browserRuns/plan";
import { Runner } from "../browserRuns/runner";
import { log } from "../log";
import type { Shell } from "../shell";
import type { BrowserRunState, ComputerRunFace, ComputerRunsEvent } from "../../shared/desktopHost.generated";
import { grantsOf, openGrant, type Grants } from "./access";
import { AllowedApps } from "./allowed";
import { careOfKeys, careOfPress, ESC_MS, middleOf, thingAt, typesReturn, type Care } from "./care";
import { type Driver, Drivers } from "./driver";
import type { Hand, Hands, Taken } from "./hands";
import type { ComputerAct } from "./pages";
import {
  appRule, byWords, computerCallHelp, computerNamesToo, hasWindow, MAX_APPS, MAX_COMPUTER_RUNS, MAX_ITEMS, nextFront, pickApp, pickWindow, readApps, readComputerCall, readDone, readLook, readWindows, wrapComputerProgram,
  type Answer, type AppInfo, type AppRule, type AppWindow, type ComputerCall, type Ref, type Target,
} from "./plan";
import { HiddenScreens, MAX_SCREENS, type NativeScreens } from "./hidden";
import { AgentScreen, monitor, type ScreenWant } from "./screens";
import { AccessPanel, Bar, standIn } from "./windows";

/** An app a run opened, and what it last read of it. */
interface OpenApp {
  info: AppInfo;
  rule: AppRule;
  pid: number;
  /** The last look: which window, and what its refs stand for. */
  seen: { window: number; refs: Map<string, Ref> } | null;
  /** The driver its last picture is of: that one can place a point of it. */
  era: number;
  /** What the run wrote here since the person last let something go out. */
  wrote: string | null;
  /** When the person's hands were last on it. */
  touched: number;
}

/** A press that waits for the person's yes. */
interface Asking {
  care: Care;
  where: string;
  what: string;
  picture: string;
  at: { x: number; y: number } | null;
  answer: (a: "yes" | "no" | "always") => void;
}

/** An app the person is asked for. */
interface Lending {
  app: AppInfo;
  rule: AppRule;
  since: number;
  answer: (yes: boolean) => void;
}

type Act = Exclude<ComputerCall, { op: "apps" | "screen" | "open" | "ask" | "windows" | "look" | "shot" }>;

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
  asking: Asking | null;
  lending: Lending | null;
  /** What it does in the apps, one thing after another: what the person was
   *  shown is what happens. */
  turn: Promise<unknown>;
  /** The driver has the app in front for a step the program asked it to. */
  front: boolean;
  /** The screen asked for, and the one it works on, from its first app on. */
  want: ScreenWant;
  screen: AgentScreen | null;
  keep: NodeJS.Timeout | null;
  /** Looks for windows its apps open meanwhile. */
  sweep: NodeJS.Timeout | null;
  /** Calls under way, and the last thing asked of an app: a run that ends in
   *  one has its driver stopped at once. */
  busy: number;
  step: Promise<unknown>;
  /** Windows on their way back to the person, who took the app over. */
  moving: Promise<unknown>;
  /** One look for windows to move after another: what each saw is so. */
  gathering: Promise<unknown>;
  /** The person's last Escape in the app. */
  esc: number;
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
  hands: Hands;
  /** What gives each agent a screen of its own; null: the driver's, for one. */
  screens: NativeScreens | null;
}

/** A page that reloads listens again in a moment: its runs go on. */
const GRACE_MS = 15_000;
/** The longer side of the driver's own pictures, when nothing else is asked. */
const PICTURE_SIDE = 1366;
/** How long an app has to show a window once opened. */
const WINDOW_MS = 8_000;
/** The driver takes the screen away from a run it hears nothing of for five
 *  minutes: one that waits for the person says it is still there. */
const KEEP_MS = 60_000;
/** How often the settings are asked about while the panel is up. */
const GRANT_MS = 1_500;
/** Hands on an app this lately are still on it when the run comes to it. */
const TOUCH_MS = 3_000;
/** An app that comes to the front this soon after a press in the Dock is the
 *  one the person pressed there. */
const DOCK_MS = 1_000;
const DOCK = "com.apple.dock";
/** …or this soon after ⌘: the driver puts back within 0.12 s what came by itself. */
const KEYED_MS = 1_000;
const STEAL_MS = 300;
/** An app the person is in goes once their hands have been off it this long. */
const REST_MS = 5_000;
/** How often a run looks for windows its apps opened on the person's screen. */
const SWEEP_MS = 200;
/** A question that comes up under a press of the person's isn't answered by it. */
const MEANT_MS = 600;
/** How long a window that gives no picture is asked again: while the person
 *  swipes from desktop to desktop, macOS has none of any (ops's Mac, 12-30). */
const PICTURE_MS = 2_000;
/** How often a run asks again for an app another one has. */
const LENT_MS = 300;
/** Looking a window over for password fields: a big one takes a second or two. */
const SECRETS_MS = 5_000;
/** The part of the window's picture a question shows, in its pixels. */
const SHOWN = { w: 560, h: 200 };

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 2000);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class ComputerRuns {
  private readonly runs = new Map<string, Run>();
  private readonly allowed: AllowedApps;
  private readonly refused = new Set<string>();
  /** Where Return was let once and for all: by agent and app, until Mafold quits. */
  private readonly returns = new Set<string>();
  private readonly faces = new Map<string, ComputerRunFace>();
  /** One question at a time. */
  private asking: Promise<unknown> = Promise.resolve();
  private readonly drivers: Drivers;
  private readonly screens: HiddenScreens | null;
  /** An app is one run's at a time: by its id, until that run ends. */
  private readonly lent = new Map<string, Run>();
  /** What is pressed and typed, in whichever run: one after another, as the
   *  driver keeps the person's app in front while it does. */
  private hitting: Promise<unknown> = Promise.resolve();
  /** The person's last press, and in which process. */
  private pressed = { pid: 0, at: 0 };
  /** When their hands were last on each. */
  private readonly touches = new Map<number, number>();
  /** The run the bar shows. */
  private barRun: Run | null = null;
  /** The windows of runs that ended, on their way back. */
  private leavingScreen: Promise<void> = Promise.resolve();
  private readonly door: Door;
  private readonly bar: Bar;
  private listening = false;
  private leaving: NodeJS.Timeout | null = null;

  constructor(
    private readonly shell: Shell,
    private readonly o: ComputerRunsOptions,
  ) {
    this.bar = new Bar((a) => this.barRun && this.press(this.barRun, a));
    this.drivers = new Drivers(o.exe, `${o.data}/computer-driver`, () => this.driverWent());
    this.allowed = new AllowedApps(join(o.data, "computer-apps.json"));
    this.screens = o.screens && new HiddenScreens(o.screens, () => screen.getPrimaryDisplay().size);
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
    for (const run of this.runs.values()) if (run.agent === agent) this.draw();
  }

  // ── the bar ───────────────────────────────────────────────────────────────

  private press(run: Run, a: ComputerAct): void {
    if (run.ended) return;
    if (run.lending) {
      if ((a === "yes" || a === "no") && Date.now() - run.lending.since > MEANT_MS) run.lending.answer(a === "yes");
      return;
    }
    if (!run.at) return;
    if (a === "stop") this.end(run, { ok: false, error: "stopped" });
    else if (a === "yes" || a === "no" || a === "always") run.asking?.answer(a);
    else if (a === "take") this.take(run);
    else if (a === "hand" && !run.asking) {
      run.screen?.again();
      this.set(run, "working");
      run.gate.open();
    }
  }

  private take(run: Run): void {
    if (run.asking) return;
    run.gate.shut();
    this.set(run, "yours");
    this.bringOver(run);
  }

  /** The app the person took over, in front of them on their own screen, and
   *  taken to the agent's again once they hand it back. */
  private bringOver(run: Run): void {
    const app = run.at;
    const d = run.driver;
    const on = run.screen;
    if (!on || !d || !app) return;
    run.moving = run.step
      .then(async () => {
        await on.back(d, app.pid);
        const w = readWindows((await d.call("list_windows", { pid: app.pid })).data).find((x) => x.shown);
        if (w && run.state === "yours") await d.call("bring_to_front", { pid: app.pid, window_id: w.id });
      })
      .catch((err: unknown) => log("computer runs: an app not brought over:", messageOf(err)));
  }

  /** The run works where the person doesn't see it. */
  private unseen(run: Run): boolean {
    return run.screen !== null && run.screen.display === null && !!run.at && run.state === "working" && !run.asking;
  }

  /** What the menu-bar item says and does for each run that is where the
   *  person can't see it: the bar's own words and buttons. */
  tray(): Array<{ title: string; says: string; take: string; stop: string; press: (a: "take" | "stop") => void }> {
    const t = (k: string, vars?: Record<string, string>) => this.shell.strings.t(`desktop.computerRuns.${k}`, vars);
    return [...this.runs.values()].flatMap((run) => {
      if (!run.at || !this.unseen(run)) return [];
      const app = run.at.info.name;
      return [{ title: `● ${app}`, says: t("working", { name: this.nameOf(run), app }), take: t("takeOver"), stop: t("stop"), press: (a: "take" | "stop") => this.press(run, a) }];
    });
  }

  /** The apps agents may use without being asked for, for the icon's menu. */
  allowedApps(): { title: string; apps: Array<{ label: string; forget: () => void }> } {
    return {
      title: this.shell.strings.t("desktop.computerRuns.allowed"),
      apps: this.allowed.list().map((a) => ({ label: `${a.name} · @${a.agent}`, forget: () => this.forget(a.agent, a.app) })),
    };
  }

  /** Not lent any more, by a run that has it now either. */
  private forget(agent: string, app: string): void {
    this.allowed.remove(agent, app);
    for (const run of [...this.runs.values()]) if (run.agent === agent && run.apps.has(app)) this.end(run, { ok: false, error: "stopped" });
    this.shell.changed();
  }

  private nameOf(run: Run): string {
    return this.faces.get(run.agent)?.name || run.agent.slice(run.agent.indexOf(":") + 1);
  }

  /** An app the person brings up from the Dock or with ⌘Tab while an agent has
   *  it on its own screen: they would see nothing come, so it is Take over. */
  private async fronted(): Promise<void> {
    const { pid, at } = this.pressed;
    const run = [...this.runs.values()].find((r) => r.driver && this.unseen(r));
    const keyed = (this.o.screens?.keyed() ?? Infinity) < KEYED_MS;
    if (!run?.driver || !(keyed || Date.now() - at < DOCK_MS)) return;
    if (keyed) await sleep(STEAL_MS);
    const apps = readApps((await run.driver.call("list_apps")).data);
    const on = apps.find((a) => a.pid === pid);
    const front = apps.find((a) => a.front);
    if (front && (keyed || !on || on.id === DOCK)) this.hand({ kind: "press", pid: front.pid, esc: false });
  }

  /** The person's hands are on an app of theirs. */
  private hand(h: Hand): void {
    if (h.kind === "front") return void this.fronted().catch(() => undefined);
    if (h.kind === "press") this.pressed = { pid: h.pid, at: Date.now() };
    this.touches.set(h.pid, Date.now());
    for (const run of this.runs.values()) {
      for (const app of run.apps.values()) if (app.pid === h.pid) app.touched = Date.now();
      if (run.ended || run.at?.pid !== h.pid) continue;
      if (h.esc) {
        const twice = Date.now() - run.esc < ESC_MS;
        run.esc = Date.now();
        if (twice) {
          this.end(run, { ok: false, error: "stopped" });
          continue;
        }
      }
      // A key typed in another app lands here while the driver has this one in front.
      if (h.kind === "key" && run.front) continue;
      if (run.state === "working") this.take(run);
    }
  }

  /** Which run the bar is for: one that asks, and it stays until it is
   *  answered; then one that waits for the person, or is in their hands; then
   *  one they can see. */
  private forBar(): Run | null {
    const runs = [...this.runs.values()].filter((r) => !r.ended && (r.lending || (r.at && !this.unseen(r))));
    if ((this.barRun?.asking || this.barRun?.lending) && runs.includes(this.barRun)) return this.barRun;
    const rank = (r: Run) => (r.asking || r.lending ? 0 : r.state === "needs-you" ? 1 : r.state === "yours" ? 2 : 3);
    return runs.sort((a, b) => rank(a) - rank(b))[0] ?? null;
  }

  private draw(): void {
    this.shell.changed();
    // Nothing over the person's own screen while an agent works on its own.
    const run = (this.barRun = this.forBar());
    if (!run) return this.bar.close();
    this.bar.display = run.screen?.display ?? null;
    const t = (k: string, vars?: Record<string, string>) => this.shell.strings.t(`desktop.computerRuns.${k}`, vars);
    const face = this.faces.get(run.agent);
    const name = this.nameOf(run);
    if (run.lending) {
      // The shell's own words, not the page's (`frozen`).
      const f = (k: string, vars?: Record<string, string>) => this.shell.strings.frozen(`desktop.${k}`, vars);
      const { app, rule } = run.lending;
      return this.bar.ask({
        name,
        image: face?.image ?? "",
        accent: face?.accent ?? "",
        onAccent: face?.onAccent ?? "",
        title: f("computerRuns.ask", { agent: `@${run.agent}`, app: app.name }),
        about: f(rule === "look" ? "computerRuns.detailLook" : "computerRuns.detail", { app: app.name }),
        where: "",
        what: "",
        picture: "",
        at: null,
        no: f("browserRuns.deny"),
        yes: f("browserRuns.allow"),
        always: "",
      });
    }
    if (!run.at) return this.bar.close();
    const app = run.at.info.name;
    if (run.asking) {
      const { care, where, what, picture, at } = run.asking;
      return this.bar.ask({
        name,
        image: face?.image ?? "",
        accent: face?.accent ?? "",
        onAccent: face?.onAccent ?? "",
        title: t(`care.${care}`, { app }),
        where,
        what,
        picture,
        at,
        no: t(`care.${care}No`),
        yes: t(`care.${care}Yes`),
        always: care === "return" ? t("care.always", { app }) : "",
      });
    }
    const who = run.state === "yours" ? "you" : run.state === "needs-you" ? "asked" : "agent";
    this.bar.show({
      name,
      bold: who === "you" ? app : name,
      image: face?.image ?? "",
      accent: face?.accent ?? "",
      onAccent: face?.onAccent ?? "",
      who,
      words: who === "you" ? t("yours", { name, app }) : who === "asked" ? t("needsYou", { name, why: run.why || t("aStep") }) : t("working", { name, app }),
      // Asked for an app on the agent's own screen: Take over brings it to them.
      take: who === "asked" && run.screen?.display !== null ? "" : t("takeOver"),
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
    if (this.runs.size >= (this.screens ? MAX_SCREENS : MAX_COMPUTER_RUNS)) return client.send({ ev: "error", error: "busy", id: req.id });
    const run: Run = { id: randomUUID(), agent: client.agent, client, runner: null, driver: null, apps: new Map(), at: null, state: "working", gate: new Gate(), asking: null, lending: null, turn: Promise.resolve(), front: false, want: "hidden", screen: null, keep: null, sweep: null, busy: 0, step: Promise.resolve(), moving: Promise.resolve(), gathering: Promise.resolve(), esc: 0, timer: null, logged: 0, shots: 0, told: false, ended: false };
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
    if (run.keep) clearInterval(run.keep);
    if (run.sweep) clearInterval(run.sweep);
    // First: what it was about to press isn't pressed.
    if (run.busy || !run.screen) run.driver?.stop();
    if (run.screen && run.driver) this.leavingScreen = Promise.allSettled([this.leavingScreen, this.leaveScreen(run, run.screen, run.driver, !run.busy)]).then(() => undefined);
    run.runner?.close();
    run.asking?.answer("no");
    run.lending?.answer(false);
    run.gate.open();
    this.runs.delete(run.id);
    for (const [id, by] of this.lent) if (by === run) this.lent.delete(id);
    if (!this.runs.size) this.o.hands.watch(null);
    this.draw();
    run.state = how.ok ? "done" : how.error === "stopped" || how.error === "closed" ? "stopped" : "failed";
    run.why = undefined;
    if (run.told) this.tell(run);
    run.client.send(how.ok ? { ev: "done", run: run.id, ok: true, value: how.value } : { ev: "done", run: run.id, ok: false, error: how.error, ...(how.message ? { message: how.message } : {}) });
    log(`computer run ${how.ok ? "done" : how.error}`);
  }

  /** Every window back where it was, and the agent's screen away: by the run's
   *  own session, or by another where that had to stop in the middle of a call. */
  private async leaveScreen(run: Run, on: AgentScreen, was: Driver, own: boolean): Promise<void> {
    const d = own ? was : this.drivers.driver(`mafold-${run.id}-back`);
    try {
      if (!own) await d.start();
      await this.keepOver(d, on).catch((err: unknown) => log("computer runs: the person's window not kept over:", messageOf(err)));
      await on.leave(d, own);
    } catch (err) {
      log("computer runs: windows not put back:", messageOf(err));
    } finally {
      d.stop();
    }
  }

  /** What the agent pressed in is over the person's own window by now, to macOS:
   *  given back so, it would cover it. Theirs goes over it first, unseen. */
  private async keepOver(d: Driver, on: AgentScreen): Promise<void> {
    const windows = readWindows((await d.call("list_windows", { on_screen_only: true })).data);
    const over = windows.find((w) => on.holds(w));
    if (!over) return;
    const front = readApps((await d.call("list_apps")).data).find((a) => a.front);
    const theirs = front && windows.find((w) => w.pid === front.pid && w.shown && !on.holds(w));
    if (theirs && theirs.z < over.z) await d.call("bring_to_front", { pid: theirs.pid, window_id: theirs.id });
  }

  private set(run: Run, state: BrowserRunState, why?: string, settings = false): void {
    if (run.ended) return;
    run.state = state;
    run.why = why || undefined;
    this.tell(run);
    this.draw();
    run.client.send({ ev: "state", run: run.id, state, ...(run.why ? { why: run.why } : {}), ...(settings ? { settings: true as const } : {}) });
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

  /** Yes once per agent and app; a no stands until Mafold quits. */
  private ask(run: Run, app: AppInfo, rule: AppRule): Promise<boolean> {
    const key = grantKey(run.agent, app.id);
    const known = () => (this.allowed.has(run.agent, app.id, rule) ? true : this.refused.has(key) ? false : null);
    const now = known();
    if (now !== null) return Promise.resolve(now);
    const answer = this.asking.then(async () => {
      const said = known();
      if (said !== null || run.ended) return !!said;
      const yes = await this.lend(run, app, rule);
      if (run.ended) return false;
      if (yes) this.allowed.add(run.agent, app, rule);
      else this.refused.add(key);
      log("computer runs:", yes ? "allowed" : "refused", run.agent, app.id);
      this.shell.changed();
      return yes;
    });
    this.asking = answer.catch(() => undefined);
    return answer;
  }

  /** Asked in the bar's place, over whatever the person is in. */
  private async lend(run: Run, app: AppInfo, rule: AppRule): Promise<boolean> {
    const test = this.shell.cfg.test?.confirm;
    if (test) return test === "yes";
    const said = await new Promise<boolean>((answer) => {
      run.lending = { app, rule, since: Date.now(), answer };
      this.set(run, "needs-you", this.shell.strings.t("desktop.computerRuns.ask", { agent: `@${run.agent}`, app: app.name }));
    });
    run.lending = null;
    this.set(run, "working");
    return said;
  }

  private reading: Promise<Grants | null> | null = null;
  /** Which of the two macOS settings are on: asked of the driver, which ends
   *  with the answer when no run has it. Null: it didn't say. */
  grants(): Promise<Grants | null> {
    this.reading ??= (async () => {
      const d = this.drivers.driver("mafold-access");
      try {
        await d.start();
        return await grantsOf(d);
      } catch (err) {
        log("computer access not read:", messageOf(err));
        return null;
      } finally {
        d.stop();
        this.reading = null;
      }
    })();
    return this.reading;
  }

  /** The driver went with runs still at work: it was stopped in the middle of
   *  another's press, or it broke. What they read of their apps was its, and so
   *  was a hidden screen: a run on one of those is over, its windows put back. */
  private driverWent(): void {
    for (const run of [...this.runs.values()]) {
      for (const app of run.apps.values()) app.seen = null;
      if (run.screen?.drivers) this.end(run, { ok: false, error: "failed", message: "the screen this run worked on went away: run the program again" });
    }
  }

  /** The run's driver, started once. */
  private async driver(run: Run): Promise<Driver> {
    if (run.driver) return run.driver;
    await this.leavingScreen;
    if (run.ended) throw new RunCallError("ended");
    if (run.driver) return run.driver;
    const d = this.drivers.driver(`mafold-${run.id}`);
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

  /** Both macOS settings on, asked for in the panel where they aren't. Screen
   *  Recording turned on here holds the run until the person goes on: macOS is
   *  asking them then whether to restart Mafold, and a program under way would
   *  be cut in the middle (ops's Mac, 12-24). */
  private async access(run: Run): Promise<void> {
    let grants = await grantsOf(await this.driver(run));
    if (grants.accessibility && grants.screen) return;
    const held = !grants.screen;
    let cancelled = false;
    let goOn = () => {};
    const wentOn = new Promise<"go">((r) => (goOn = () => r("go")));
    const panel = new AccessPanel((a) => {
      if (a === "cancel") cancelled = true;
      else if (a === "go") goOn();
      else if (a === "accessibility" || a === "screen") void openGrant(a);
    });
    const draw = (g: Grants) => {
      const t = (k: string) => this.shell.strings.t(`desktop.computerRuns.access.${k}`);
      panel.show({
        ...g,
        words: {
          title: t("title"), body: t("body"), accessibility: t("accessibility"), accessibilityWhy: t("accessibilityWhy"), screen: t("screen"), screenWhy: t("screenWhy"),
          turnOn: t("turnOn"), on: t("on"), reopen: t("reopen"), cancel: t("cancel"), go: t("go"),
        },
      });
    };
    // With no app touched yet, the client may start the program again after
    // macOS restarts Mafold.
    this.set(run, "needs-you", "turn on Accessibility and Screen Recording for Mafold in System Settings", !run.apps.size);
    try {
      while (!(grants.accessibility && grants.screen)) {
        draw(grants);
        await sleep(GRANT_MS);
        if (run.ended) throw new RunCallError("ended");
        if (cancelled) throw new RunCallError("denied", "your owner didn't turn on the macOS settings this needs");
        const d = await this.driver(run);
        d.renew();
        grants = await grantsOf(d);
      }
      if (held) {
        draw(grants);
        while ((await Promise.race([wentOn, sleep(GRANT_MS)])) !== "go") {
          if (run.ended) throw new RunCallError("ended");
          if (cancelled) throw new RunCallError("denied", "your owner closed the panel for the macOS settings this needs");
        }
        if (run.ended) throw new RunCallError("ended");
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
    run.busy += 1;
    try {
      const value = await this.perform(run, call);
      return run.ended ? JSON.stringify({ error: "ended" }) : JSON.stringify({ value: value ?? null });
    } catch (err) {
      if (run.ended) return JSON.stringify({ error: "ended" });
      if (err instanceof RunCallError) return JSON.stringify({ error: err.code, message: err.message });
      log("computer run call failed:", call.op, String(err));
      return JSON.stringify({ error: "failed", message: messageOf(err) });
    } finally {
      run.busy -= 1;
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
    if (call.op === "apps") return readApps((await (await this.driver(run)).call("list_apps")).data).map(({ pid: _pid, front: _front, ...a }) => ({ ...a, use: appRule(a.id) }));
    if (call.op === "screen") return this.wantScreen(run, call.on);
    if (call.op === "open") return this.open(run, call.name);
    const app = run.apps.get(call.app);
    if (!app) throw new RunCallError("missing", "open the app first: computer.open(name)");
    if (run.at !== app) {
      run.at = app;
      this.tell(run);
      this.draw();
      // They are in it now: it is theirs until they hand it back.
      if (Date.now() - app.touched < TOUCH_MS) {
        this.take(run);
        await run.gate.pass();
        if (run.ended) throw new RunCallError("ended");
      }
    }
    const d = await this.driver(run);
    const windows = await this.windowsOf(run, d, app);
    if (call.op === "windows") return windows.map(({ pid: _pid, z: _z, away: _away, ...w }) => w);
    const win = pickWindow(windows, call.window, app.info.name);
    // Never worked in where the person has it before them (ops 12-30).
    if (run.screen?.stuck(win)) throw new RunCallError("refused", `${app.info.name}'s window won't come to your screen, as one in full screen won't: computer.ask("take ${app.info.name} out of full screen"), then go on`);
    if (call.op === "look") return this.look(d, app, win, call.find);
    if (call.op === "shot") return this.shot(run, d, app, win, call.name);
    if (app.rule === "look") throw new RunCallError("refused", `${app.info.name} is only for looking at: what is typed there runs as your owner. Run commands with your own tools`);
    const done = run.turn.then(() => this.act(run, d, app, win, call));
    run.turn = done.catch(() => undefined);
    return done;
  }

  private wantScreen(run: Run, on: ScreenWant): null {
    if (run.apps.size) throw new RunCallError("call", "say the screen before the first computer.open: a run stays on one");
    if (typeof on === "number" && !this.monitor(on)) throw new RunCallError("missing", `there is no monitor ${on} here now: leave computer.screen out for a screen of your own`);
    run.want = on;
    return null;
  }

  private monitor(n: number): ReturnType<typeof monitor> {
    return monitor(screen.getAllDisplays().filter((d) => !this.screens?.has(d.id)), screen.getPrimaryDisplay().id, n);
  }

  /** The screen the run's apps are worked in on, from its first one. With none
   *  to give there is no run: the person's own is never worked on. */
  private async screenOf(run: Run, d: Driver): Promise<void> {
    if (run.screen) return;
    if (typeof run.want === "number") {
      const m = this.monitor(run.want);
      if (!m) throw new RunCallError("missing", `monitor ${run.want} isn't there any more: leave computer.screen out for a screen of your own`);
      run.screen = AgentScreen.onMonitor(m);
      return;
    }
    if (this.screens) {
      try {
        const on = await this.screens.lend();
        if (run.ended) {
          await on.free();
          throw new RunCallError("ended");
        }
        run.screen = AgentScreen.lent(on);
        return;
      } catch (err) {
        if (run.ended) throw err;
        log("computer runs: no screen of this app's own:", messageOf(err));
      }
    }
    try {
      run.screen = await AgentScreen.ofDriver(d);
      run.keep = setInterval(() => void d.call("agent_display", { action: "list" }).catch(() => undefined), KEEP_MS);
    } catch (err) {
      if (run.ended) throw err;
      log("computer runs: no screen of its own:", messageOf(err));
      throw new RunCallError("failed", "this Mac gave you no screen of your own, and your owner's is never worked on: nothing was touched. Tell them, and try once more later");
    }
  }

  /** An app's windows, on the agent's screen where it has one. */
  private windowsOf(run: Run, d: Driver, app: OpenApp): Promise<AppWindow[]> {
    const mine = run.gathering.then(() => this.gather(run, d, app));
    run.gathering = mine.catch(() => undefined);
    return mine;
  }

  private async gather(run: Run, d: Driver, app: OpenApp): Promise<AppWindow[]> {
    const list = async () => readWindows((await d.call("list_windows", { pid: app.pid })).data);
    await run.moving;
    const windows = await list();
    // The person has it: it is on their screen until they hand it back.
    if (!run.screen || run.ended || run.state === "yours") return windows;
    if (!(await run.screen.gather(d, windows))) return windows;
    await this.stepAside(run, d, app);
    return list();
  }

  /** The app just taken may be the one the person is in. Left in front it would
   *  have their keys: the next of theirs is put in front, before anything is
   *  pressed. */
  private stepAside(run: Run, d: Driver, app: OpenApp): Promise<unknown> {
    const go = this.hitting.then(async () => {
      if (run.ended) return;
      const apps = readApps((await d.call("list_apps")).data);
      if (!apps.some((a) => a.front && a.pid === app.pid)) return;
      const to = nextFront(apps, readWindows((await d.call("list_windows", { on_screen_only: true })).data), new Set([...this.lent.keys(), app.info.id]));
      if (!to) return standIn();
      await d.call("bring_to_front", { pid: to.pid, window_id: to.id });
    });
    this.hitting = go.catch(() => undefined);
    return go.catch((err: unknown) => log("computer runs: the person's next app not put in front:", messageOf(err)));
  }

  /** An app is worked in by one run at a time: the next waits until that one
   *  ends. One that has an app already doesn't wait for another's, which may
   *  be waiting for its own. */
  private async borrow(run: Run, app: AppInfo): Promise<void> {
    for (let said = false; ; ) {
      const by = this.lent.get(app.id);
      if (!by || by === run) break;
      if (run.apps.size) throw new RunCallError("refused", `another agent is working in ${app.name} now: finish what you can without it, and run again for it later`);
      if (!said) this.log(run, `(another agent is working in ${app.name}: waiting for it to end)`);
      said = true;
      await sleep(LENT_MS);
      if (run.ended) throw new RunCallError("ended");
    }
    this.lent.set(app.id, run);
    // Its windows may still be on their way back from the last one.
    await this.leavingScreen;
    if (run.ended) throw new RunCallError("ended");
  }

  private async open(run: Run, name: string): Promise<{ id: string; name: string }> {
    const info = pickApp(readApps((await (await this.driver(run)).call("list_apps")).data), name);
    const rule = appRule(info.id);
    if (rule === "no") throw new RunCallError("refused", `${info.name} is never lent to an agent: ask your owner to do that part, computer.ask(why)`);
    if (!run.apps.has(info.id) && run.apps.size >= MAX_APPS) throw new RunCallError("refused", `a run has ${MAX_APPS} apps at most`);
    if (!(await this.ask(run, info, rule))) throw new RunCallError("denied", `your owner said no to ${info.name}`);
    if (run.ended) throw new RunCallError("ended");
    await this.borrow(run, info);
    await this.access(run);
    const d = await this.driver(run);
    await this.screenOf(run, d);
    await this.rested(run, d, info.pid);
    let pid = info.pid;
    // One with a window open is worked in as it is. Launching it again asks it to
    // reopen, and some (WeChat) come to the front for that, under the person's keys.
    if (!pid || !hasWindow(readWindows((await d.call("list_windows", { pid })).data))) {
      const opened = await d.call("launch_app", { bundle_id: info.id });
      pid = Number(opened.data.pid) || 0;
      if (pid <= 0) throw new RunCallError("failed", `${info.name} didn't open: ${opened.text.slice(0, 400)}`);
    }
    const app: OpenApp = { info, rule, pid, seen: null, era: 0, wrote: null, touched: 0 };
    run.apps.set(info.id, app);
    run.at = app;
    this.tell(run);
    this.draw();
    const until = Date.now() + WINDOW_MS;
    while (!(await this.windowsOf(run, d, app)).length && Date.now() < until && !run.ended) await sleep(50);
    if (run.screen?.display === null) run.sweep ??= setInterval(() => void this.sweepUp(run, d), SWEEP_MS);
    return { id: info.id, name: info.name };
  }

  /** An app the person is in isn't taken from under their hands: it goes once
   *  they have been off it a while, or are in another. */
  private async rested(run: Run, d: Driver, pid: number): Promise<void> {
    // Accessibility is on by now: macOS says nothing of the hands without it.
    if (!this.o.hands.watch((h) => this.hand(h))) log("computer runs: macOS doesn't say when the person's hands are on an app");
    const since = Date.now();
    for (let said = false; ; said = true) {
      if (run.ended) throw new RunCallError("ended");
      const front = readApps((await d.call("list_apps")).data).find((a) => a.front);
      if (!front || front.pid !== pid) return;
      if (powerMonitor.getSystemIdleTime() * 1000 >= REST_MS || Date.now() - Math.max(since, this.touches.get(pid) ?? 0) >= REST_MS) return;
      if (!said) this.log(run, `(your owner is in ${front.name} now: waiting for them to rest)`);
      await sleep(LENT_MS);
    }
  }

  private sweeping = new Set<Run>();
  /** Windows a run's apps opened since, off the person's screen: one may come
   *  long after the press that asked for it. */
  private async sweepUp(run: Run, d: Driver): Promise<void> {
    if (this.sweeping.has(run) || run.state !== "working") return;
    this.sweeping.add(run);
    try {
      for (const app of run.apps.values()) if (!run.ended && run.state === "working") await this.windowsOf(run, d, app);
    } catch {
      // The app went, or the run did.
    } finally {
      this.sweeping.delete(run);
    }
  }

  private async look(d: Driver, app: OpenApp, win: AppWindow, find?: string): Promise<unknown> {
    const a = await d.call("get_window_state", { pid: win.pid, window_id: win.id, include_screenshot: true, screenshot_format: "jpeg", tree_format: "both", max_elements: MAX_ITEMS, ...(find ? { query: find } : null) });
    const { look, refs } = readLook(a.data, win.title);
    app.seen = { window: win.id, refs };
    app.era = d.era;
    return { window: win.id, ...look };
  }

  private async shot(run: Run, d: Driver, app: OpenApp, win: AppWindow, called: string): Promise<unknown> {
    const pic = await this.sight(d, win);
    app.era = d.era;
    run.shots += 1;
    const name = called || `shot-${run.shots}`;
    run.client.send({ ev: "shot", run: run.id, name, jpeg: pic.jpeg.toString("base64") });
    return { name, window: win.id, w: pic.w, h: pic.h };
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
      a = await d.call("get_window_state", { pid: win.pid, window_id: win.id, include_screenshot: false, tree_format: "elements", max_elements: 2000, timeout_ms: SECRETS_MS }, { session: `mafold-${run.id}-check` });
    } catch {
      return; // a window that says nothing of itself has nothing to go by
    }
    if ([...readLook(a.data, "").refs.values()].some((r) => r.secret))
      throw new RunCallError("password", "this window has a password field: say which field you mean by its ref, app.type(text, {at: \"e12\"}), and never the password's");
  }

  /** The window's picture as it is now, apart from the program's own looks. */
  private pictureNow(run: Run, d: Driver, win: AppWindow): Promise<Taken | null> {
    return this.sight(d, win, `mafold-${run.id}-check`).catch(() => null);
  }

  /** The window's picture: the driver's, or macOS's own where the driver has
   *  none (a window on another desktop, a part of it past the screen's edge). */
  private async sight(d: Driver, win: AppWindow, session?: string): Promise<Taken> {
    for (const until = Date.now() + PICTURE_MS; ; await sleep(200)) {
      const [pic, why] = await this.sightNow(d, win, session);
      if (pic) return pic;
      if (Date.now() > until) throw why;
    }
  }

  private async sightNow(d: Driver, win: AppWindow, session?: string): Promise<[Taken | null, unknown]> {
    let why: unknown;
    try {
      const a = await d.call("get_window_state", { pid: win.pid, window_id: win.id, include_screenshot: true, include_accessibility_tree: false, screenshot_format: "jpeg" }, session ? { session } : {});
      const [w, h] = [Number(a.data.screenshot_width) || 0, Number(a.data.screenshot_height) || 0];
      if (a.picture && w && h) return [{ jpeg: Buffer.from(a.picture, "base64"), w, h }, null];
      why = new RunCallError("failed", `no picture of the window: ${a.text.slice(0, 400) || "the driver gave none"}`);
    } catch (err) {
      // Gone, or the run ended: nothing to take a picture of.
      if (!(err instanceof RunCallError) || err.code !== "failed") throw err;
      why = err;
    }
    return [await this.o.hands.picture(win.id, PICTURE_SIDE).catch(() => null), why];
  }

  /** What the person is asked before this, if anything is: what the thing is
   *  called, by the app or in the window's picture. */
  private async careOf(run: Run, d: Driver, app: OpenApp, win: AppWindow, call: Act): Promise<Pick<Asking, "care" | "what" | "picture" | "at"> | null> {
    let care: Care | null = null;
    let what = "";
    let ref: Ref | null = null;
    let at: { x: number; y: number } | null = null;
    let pic: Awaited<ReturnType<ComputerRuns["pictureNow"]>> = null;
    if (call.op === "click" && call.button === "left") {
      if ("x" in call.target) {
        at = call.target;
        pic = await this.pictureNow(run, d, win);
        if (app.seen?.window === win.id && pic) ref = thingAt(app.seen.refs.values(), win, pic, at.x, at.y);
        const words = pic ? await this.o.hands.read(pic.jpeg, at.x, at.y).catch(() => null) : null;
        what = ref?.name || words || "";
        care = careOfPress([ref?.name, words], app.wrote !== null);
      } else {
        ref = this.refOf(app, call.target);
        what = ref?.name ?? "";
        // A thing the app gives no name: what its picture says it is.
        if (ref && !what.trim()) {
          pic = await this.pictureNow(run, d, win);
          at = pic && middleOf(ref, win, pic);
          what = (pic && at && (await this.o.hands.read(pic.jpeg, at.x, at.y).catch(() => null))) || "";
        }
        care = careOfPress([what], app.wrote !== null);
      }
    } else if (call.op === "key") care = careOfKeys(call.keys);
    else if (call.op === "type" && typesReturn(call.text)) {
      care = "return";
      what = call.text;
    }
    if (!care || (care === "return" && this.returns.has(grantKey(run.agent, app.info.id)))) return null;
    pic ??= await this.pictureNow(run, d, win);
    if (!at && ref && pic) at = middleOf(ref, win, pic);
    // What goes out is what was written; a payment or a deletion is what was pressed.
    if (care === "send" || care === "press" || (care === "return" && call.op === "key")) what = app.wrote || what;
    return { care, what: what.slice(0, 600), ...crop(pic, at) };
  }

  private refOf(app: OpenApp, t: Exclude<Target, { x: number }>): Ref | null {
    const refs = app.seen?.refs;
    return (refs && ("ref" in t ? refs.get(t.ref) : byWords(refs, t.words))) || null;
  }

  /** The person's yes to one press, in the bar's place. Nothing else of the
   *  run moves meanwhile. */
  private async letGo(run: Run, app: OpenApp, win: AppWindow, q: Pick<Asking, "care" | "what" | "picture" | "at">): Promise<void> {
    run.gate.shut();
    const said = await new Promise<"yes" | "no" | "always">((answer) => {
      run.asking = { ...q, where: win.title && win.title !== app.info.name ? `${app.info.name} · ${win.title}` : app.info.name, answer };
      this.set(run, "needs-you", this.shell.strings.t(`desktop.computerRuns.care.${q.care}`, { app: app.info.name }));
    });
    run.asking = null;
    if (run.ended) throw new RunCallError("ended");
    this.set(run, "working");
    run.gate.open();
    log("computer runs:", q.care, said === "no" ? "refused" : "let go");
    if (said === "always") this.returns.add(grantKey(run.agent, app.info.id));
    if (said === "no") throw new RunCallError("declined", "your owner said no to this press: leave it as it is, don't try it another way, and tell them where it stands");
    app.wrote = null;
  }

  private async act(run: Run, d: Driver, app: OpenApp, win: AppWindow, call: Act): Promise<unknown> {
    const at = call.op === "click" || call.op === "fill" ? call.target : call.at;
    const named = at ? await this.aim(d, app, win, at) : {};
    const era = d.era;
    // A token carries its window; a point and the keyboard need it said.
    const on = { pid: win.pid, window_id: win.id, ...named, ...(call.front ? { delivery_mode: "foreground" } : null) };
    const types = call.op === "type" || (call.op === "key" && (!call.keys.some((k) => k === "cmd" || k === "ctrl") || call.keys.at(-1) === "v"));
    if (types && !("element_token" in named)) await this.noSecrets(run, d, win);
    const q = await this.careOf(run, d, app, win, call);
    // The person may have taken it while this was being read.
    await run.gate.pass();
    if (run.ended) throw new RunCallError("ended");
    if (q) await this.letGo(run, app, win, q);
    // Taken over and handed back meanwhile: to the agent's screen again.
    await this.windowsOf(run, d, app);
    if (run.ended) throw new RunCallError("ended");
    const step = this.hitting.then(async () => {
      if (run.ended) throw new RunCallError("ended");
      if ("element_token" in named && d.era !== era) throw new RunCallError("missing", "what was looked at is out of date, and nothing was pressed: app.look() again");
      // A new driver has no picture to place the point in: the same one again.
      if ("x" in named && app.era && d.era !== app.era) {
        await this.sight(d, win);
        app.era = d.era;
        if (run.ended) throw new RunCallError("ended");
      }
      run.front = !!call.front;
      return this.step(d, win, on, named, call);
    });
    this.hitting = step.catch(() => undefined);
    run.step = step.catch(() => undefined);
    try {
      const done = await step;
      // A window it opened is the agent's to work in: off the person's screen.
      if (run.screen) await this.windowsOf(run, d, app);
      return done;
    } finally {
      run.front = false;
      if (call.op === "type") app.wrote = (app.wrote ?? "") + call.text;
      else if (call.op === "fill") app.wrote = call.text || app.wrote;
      else if (call.op === "key" && call.keys.at(-1) === "v" && call.keys.includes("cmd")) app.wrote ??= "";
    }
  }

  private async step(d: Driver, win: AppWindow, on: Record<string, unknown>, named: Record<string, unknown>, call: Act): Promise<unknown> {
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

/** The window's picture around a point (its middle, for none), and where in
 *  that the point is. */
function crop(pic: { jpeg: Buffer; w: number; h: number } | null, at: { x: number; y: number } | null): Pick<Asking, "picture" | "at"> {
  if (!pic) return { picture: "", at: null };
  const img = nativeImage.createFromBuffer(pic.jpeg);
  const size = img.getSize();
  if (!size.width || !size.height) return { picture: "", at: null };
  const url = (i: Electron.NativeImage) => `data:image/jpeg;base64,${i.toJPEG(80).toString("base64")}`;
  // No place to show (a key): the whole window.
  if (!at) return { picture: url(img.resize({ width: Math.min(size.width, SHOWN.w) })), at: null };
  const [w, h] = [Math.min(SHOWN.w, size.width), Math.min(SHOWN.h, size.height)];
  const x = Math.round(Math.min(size.width - w, Math.max(0, at.x - w / 2)));
  const y = Math.round(Math.min(size.height - h, Math.max(0, at.y - h / 2)));
  return { picture: url(img.crop({ x, y, width: w, height: h })), at: { x: (at.x - x) / w, y: (at.y - y) / h } };
}
