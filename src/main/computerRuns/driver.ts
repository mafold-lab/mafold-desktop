// The driver (Cua Driver, MIT: https://github.com/trycua/cua), which reads
// and works the other apps' windows for a run (index.ts). It is a program of
// its own beside the app (scripts/fetch-cua.mjs, pinned in cua.lock.json),
// started for a run and gone with it, as this app's own child: macOS then
// holds it to what the person allowed "Mafold" (Accessibility, Screen
// Recording), and there is no second name in those lists.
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

export interface DriverOptions {
  exe: string;
  /** Where it may keep things. */
  home: string;
  /** Its name for the run: the cursor it draws, and what it read. */
  session: string;
}

export class Driver {
  private child: ChildProcess | null = null;
  private dir: string | null = null;
  private socket = "";
  private stopped = false;

  constructor(private readonly o: DriverOptions) {}

  async start(): Promise<void> {
    // Its own folder in the system's temp: a socket's path has to be short.
    this.dir = mkdtempSync(join(tmpdir(), "mafold-cu-"));
    chmodSync(this.dir, 0o700);
    mkdirSync(this.o.home, { recursive: true, mode: 0o700 });
    this.socket = join(this.dir, "d.sock");
    const args = ["serve", "--embedded", "--parent-liveness-stdio", "--no-permissions-gate", "--no-automation-prompts", "--permission-mode", "standard", "--host-bundle-id", APP_ID, "--socket", this.socket];
    const env: NodeJS.ProcessEnv = {
      CUA_DRIVER_EMBEDDED: "1",
      CUA_DRIVER_HOST_BUNDLE_ID: APP_ID,
      CUA_DRIVER_RS_HOME: this.o.home,
      CUA_DRIVER_RS_TELEMETRY_ENABLED: "false",
      CUA_TELEMETRY_ENABLED: "false",
      CUA_DRIVER_RS_UPDATE_CHECK: "false",
    };
    for (const k of ["HOME", "PATH", "TMPDIR", "USER", "LOGNAME", "LANG", "DISPLAY", "XAUTHORITY", "__CF_USER_TEXT_ENCODING"]) if (process.env[k]) env[k] = process.env[k];
    const child = spawn(this.o.exe, args, { env, stdio: ["pipe", "ignore", "ignore"] });
    this.child = child;
    let failed = "";
    child.stdin?.on("error", () => {});
    child.on("error", (err) => {
      failed = err.message;
    });
    child.on("exit", (code, signal) => {
      failed ||= `it ended (${signal ?? code})`;
      if (!this.stopped) log("computer driver ended:", String(signal ?? code));
    });
    const until = Date.now() + START_MS;
    while (!existsSync(this.socket)) {
      if (failed || this.stopped || Date.now() > until) {
        this.stop();
        throw new RunCallError("failed", `the driver didn't start: ${failed || "it took too long"}`);
      }
      await new Promise((r) => setTimeout(r, 30));
    }
  }

  /** One tool of the driver's. */
  call(name: string, args: Record<string, unknown> = {}, { ms = CALL_MS, session = this.o.session }: { ms?: number; session?: string } = {}): Promise<Answer> {
    if (this.stopped) return Promise.reject(new RunCallError("ended"));
    return new Promise((resolve, reject) => {
      const s = connect(this.socket);
      const parts: Buffer[] = [];
      let size = 0;
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        s.destroy();
        try {
          fn();
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      };
      const lost = () => done(() => reject(this.stopped ? new RunCallError("ended") : new RunCallError("failed", "the driver went")));
      const timer = setTimeout(() => done(() => reject(new RunCallError("failed", `the app didn't answer within ${Math.round(ms / 1000)} s`))), ms);
      s.on("connect", () => s.write(`${JSON.stringify({ method: "call", name, args: { ...args, session } })}\n`));
      s.on("data", (d: Buffer) => {
        size += d.length;
        if (size > MAX_ANSWER_LINE) return lost();
        parts.push(d);
        if (d.includes(10)) done(() => resolve(readAnswer(Buffer.concat(parts).toString("utf8").split("\n", 1)[0])));
      });
      s.on("error", lost);
      s.on("close", lost);
    });
  }

  /** Done with it, whatever it is doing: a click it was about to make isn't made. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    try {
      this.child?.stdin?.end();
      this.child?.kill("SIGKILL");
    } catch {
      /* already gone */
    }
    if (this.dir) rmSync(this.dir, { recursive: true, force: true });
    this.dir = null;
  }
}
