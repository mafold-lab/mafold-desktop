// The driver (Cua Driver, MIT: https://github.com/trycua/cua), which reads
// and works the other apps' windows for the runs (index.ts). It is a program of
// its own beside the app (scripts/fetch-cua.mjs, pinned in cua.lock.json),
// started for the first run and gone with the last, as this app's own child:
// macOS then holds it to what the person allowed "Mafold" (Accessibility,
// Screen Recording), and there is no second name in those lists.
//
// One for all of them, each run a session of it: with two of these programs
// alive, macOS stops giving either its pictures (12-30, GitHub's Macs: half a
// minute for each).
//
// It answers on a socket in a folder only this account may enter, one JSON
// line a call (its `serve`'s own protocol: the version is pinned, so the
// words are too). It lives as long as its stdin, which is ours: if this app
// dies, it goes. It sends nothing home.

import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RunCallError } from "../browserRuns/plan";
import { APP_ID } from "../config";
import { log } from "../log";
import { readAnswer, type Answer } from "./plan";

const START_MS = 10_000;
/** The driver itself waits up to 10 s for the person's hands to leave an app. */
export const CALL_MS = 45_000;
/** A picture of a big window, as base64, in one line. */
const MAX_ANSWER_LINE = 48 * 1024 * 1024;

/** What only asks. Anything else under way when its run is stopped takes the
 *  program with it, so that it isn't done. */
const ASKS = new Set(["check_permissions", "list_apps", "list_windows", "get_window_state"]);
/** What may not be done twice: whether it was isn't known once the program is gone. */
const PRESSES = new Set(["click", "type_text", "set_value", "press_key", "hotkey", "scroll"]);

/** The program went before it answered. */
class Lost extends Error {}

/** One process of it. */
class Program {
  private child: ChildProcess | null = null;
  private dir: string | null = null;
  private socket = "";
  gone = false;

  constructor(
    private readonly exe: string,
    /** Where it may keep things. */
    private readonly home: string,
    private readonly wentAway: () => void,
  ) {}

  async start(): Promise<void> {
    // Its own folder in the system's temp: a socket's path has to be short.
    this.dir = mkdtempSync(join(tmpdir(), "mafold-cu-"));
    chmodSync(this.dir, 0o700);
    mkdirSync(this.home, { recursive: true, mode: 0o700 });
    this.socket = join(this.dir, "d.sock");
    const args = ["serve", "--embedded", "--parent-liveness-stdio", "--no-permissions-gate", "--no-automation-prompts", "--permission-mode", "standard", "--host-bundle-id", APP_ID, "--socket", this.socket];
    const env: NodeJS.ProcessEnv = {
      CUA_DRIVER_EMBEDDED: "1",
      CUA_DRIVER_HOST_BUNDLE_ID: APP_ID,
      CUA_DRIVER_RS_HOME: this.home,
      CUA_DRIVER_RS_TELEMETRY_ENABLED: "false",
      CUA_TELEMETRY_ENABLED: "false",
      CUA_DRIVER_RS_UPDATE_CHECK: "false",
    };
    for (const k of ["HOME", "PATH", "TMPDIR", "USER", "LOGNAME", "LANG", "DISPLAY", "XAUTHORITY", "__CF_USER_TEXT_ENCODING"]) if (process.env[k]) env[k] = process.env[k];
    const child = spawn(this.exe, args, { env, stdio: ["pipe", "ignore", "ignore"] });
    this.child = child;
    let failed = "";
    child.stdin?.on("error", () => {});
    child.on("error", (err) => {
      failed = err.message;
    });
    child.on("exit", (code, signal) => {
      failed ||= `it ended (${signal ?? code})`;
      if (this.gone) return;
      log("computer driver ended:", String(signal ?? code));
      this.kill();
    });
    const until = Date.now() + START_MS;
    while (!existsSync(this.socket)) {
      if (failed || this.gone || Date.now() > until) {
        this.kill();
        throw new RunCallError("failed", `the driver didn't start: ${failed || "it took too long"}`);
      }
      await new Promise((r) => setTimeout(r, 30));
    }
  }

  /** `stop` gives up the wait; what was asked is done all the same. */
  ask(name: string, args: Record<string, unknown>, ms: number, stop?: AbortSignal): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const s = connect(this.socket);
      const parts: Buffer[] = [];
      let size = 0;
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        stop?.removeEventListener("abort", stopped);
        s.destroy();
        try {
          fn();
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      };
      const lost = () => done(() => reject(new Lost()));
      const stopped = () => done(() => reject(new RunCallError("ended")));
      const timer = setTimeout(() => done(() => reject(new RunCallError("failed", `the app didn't answer within ${Math.round(ms / 1000)} s`))), ms);
      stop?.addEventListener("abort", stopped);
      s.on("connect", () => s.write(`${JSON.stringify({ method: "call", name, args })}\n`));
      s.on("data", (d: Buffer) => {
        size += d.length;
        if (size > MAX_ANSWER_LINE) return done(() => reject(new RunCallError("failed", "the driver said too much")));
        parts.push(d);
        if (d.includes(10)) done(() => resolve(readAnswer(Buffer.concat(parts).toString("utf8").split("\n", 1)[0])));
      });
      s.on("error", lost);
      s.on("close", lost);
    });
  }

  /** At once, whatever it is doing: a click it was about to make isn't made. */
  kill(): void {
    if (this.gone) return;
    this.gone = true;
    try {
      this.child?.stdin?.end();
      this.child?.kill("SIGKILL");
    } catch {
      /* already gone */
    }
    if (this.dir) rmSync(this.dir, { recursive: true, force: true });
    this.dir = null;
    this.wentAway();
  }
}

/** The one program, for whoever has a use for it now. */
export class Drivers {
  private live: Program | null = null;
  private coming: Promise<Program> | null = null;
  private readonly users = new Set<Driver>();
  /** Which one it is: a ref is of the one that gave it. */
  era = 0;

  constructor(
    private readonly exe: string,
    private readonly home: string,
    /** It went while somebody still uses it: the next call has a new one, which
     *  knows no ref and has no screen of the old one's. */
    private readonly lost: () => void,
  ) {}

  /** `session`: its name there, for the cursor it draws and what it read. */
  driver(session: string): Driver {
    return new Driver(this, session);
  }

  /** The program, started where there is none. */
  program(): Promise<Program> {
    if (!this.coming && this.live) return Promise.resolve(this.live);
    this.coming ??= (async () => {
      this.era += 1;
      const p: Program = new Program(this.exe, this.home, () => {
        if (this.live !== p) return;
        this.live = null;
        if (this.users.size) this.lost();
      });
      this.live = p;
      await p.start();
      return p;
    })().finally(() => (this.coming = null));
    return this.coming;
  }

  join(d: Driver): void {
    this.users.add(d);
  }

  /** One is done. `cut`: with something under way that isn't to be done. */
  part(d: Driver, cut: boolean, sessions: Iterable<string>): void {
    this.users.delete(d);
    if (cut || !this.users.size) return this.restart();
    for (const session of sessions) void this.live?.ask("end_session", { session }, CALL_MS).catch(() => undefined);
  }

  /** The next call has a new one. */
  restart(): void {
    this.live?.kill();
  }
}

/** One run's part of the program. */
export class Driver {
  private readonly over = new AbortController();
  private readonly sessions = new Set<string>();
  private doing = 0;

  constructor(
    private readonly all: Drivers,
    private readonly session: string,
  ) {}

  async start(): Promise<void> {
    this.all.join(this);
    try {
      await this.all.program();
    } catch (err) {
      this.stop();
      throw err;
    }
  }

  get era(): number {
    return this.all.era;
  }

  /** One tool of the driver's. Asked again, once, of a new program where the
   *  old one went first, as it does when another run is stopped in the middle
   *  of a press; never a press. */
  async call(name: string, args: Record<string, unknown> = {}, { ms = CALL_MS, session = this.session }: { ms?: number; session?: string } = {}): Promise<Answer> {
    for (let again = false; ; again = true) {
      if (this.over.signal.aborted) throw new RunCallError("ended");
      const program = await this.all.program();
      if (this.over.signal.aborted) throw new RunCallError("ended");
      this.sessions.add(session);
      const does = !ASKS.has(name);
      if (does) this.doing += 1;
      try {
        return await program.ask(name, { ...args, session }, ms, this.over.signal);
      } catch (err) {
        if (!(err instanceof Lost)) throw err;
        if (again || PRESSES.has(name)) throw new RunCallError("failed", "the driver went");
        // Its last breath: the socket goes before the process is seen to.
        program.kill();
      } finally {
        if (does) this.doing -= 1;
      }
    }
  }

  /** A new program for the next call: macOS tells one what was allowed when it
   *  started, and goes on telling it so. */
  renew(): void {
    this.all.restart();
  }

  /** Done with it, whatever it is doing: a click it was about to make isn't made. */
  stop(): void {
    if (this.over.signal.aborted) return;
    const cut = this.doing > 0;
    this.over.abort();
    this.all.part(this, cut, this.sessions);
  }
}
