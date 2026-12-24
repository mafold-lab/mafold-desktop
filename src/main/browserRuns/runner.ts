// Where an agent's program runs (cap `browser-runs`): a page of its own, never
// shown, sandboxed as a site is, in a session that reaches nothing — every
// request refused, every permission no, no window, no download, nowhere to go
// — with one way out: the calls its preload hands the shell
// (src/preload/runner.ts), each checked against its run (`RunnerHost`). No Node,
// no files, no environment. What it has is the tabs it opened.
//
// The plan put it in a utilityProcess with a Node `vm`, as ego lite runs its
// programs in an embedded Node. But Node's `vm` is no wall (Node says so):
// anything of the outside that reaches the program hands it Node, and with it
// the computer. A renderer's sandbox is the wall a site meets; the program
// meets the same one, and still talks to the shell over Mojo, by IPC.
//
// Stopping is closing it: a program in an endless loop goes with its renderer.

import { join } from "node:path";
import { ipcMain, session as electronSession, WebContentsView, type Session, type WebContents } from "electron";

import { log } from "../log";
import { RUN_CALL, RUN_LOG } from "./channels";

/** Held in memory: nothing it does reaches the disk. */
const PARTITION = "mafold-browser-runner";

/** The page: nothing in it, and nothing it may load. The program is put in
 *  by the shell (`executeJavaScript`), which no policy of the page stops. */
export const RUNNER_PAGE = `data:text/html;charset=utf-8,${encodeURIComponent(
  `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><title>mafold run</title>`,
)}`;

let guarded: Session | null = null;

/** The runner's session, its guards on before its first page. Its requests
 *  are refused; WebRTC, which doesn't ask, is sent to a proxy that isn't
 *  there (with `disable_non_proxied_udp` on each page). */
function runnerSession(): Session {
  if (guarded) return guarded;
  const ses = electronSession.fromPartition(PARTITION);
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: details.url !== RUNNER_PAGE }));
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on("will-download", (e) => e.preventDefault());
  void ses.setProxy({ mode: "fixed_servers", proxyRules: "socks5://127.0.0.1:9", proxyBypassRules: "<-loopback>" }).catch((err: unknown) => log("browser runner proxy not set:", String(err)));
  guarded = ses;
  return ses;
}

/** What a runner's page may do: its calls, answered with JSON, and its
 *  console. `gone`: its page crashed. */
export interface RunnerHost {
  call: (json: unknown) => Promise<string>;
  log: (text: string) => void;
  gone: (why: string) => void;
}

/** Each runner's page, and what answers it: a call is answered only for the
 *  run it belongs to — a browser run's (index.ts) or a computer run's
 *  (computerRuns/). */
const hosts = new Map<WebContents, RunnerHost>();
let wired = false;
function wire(): void {
  if (wired) return;
  wired = true;
  ipcMain.handle(RUN_CALL, (e, json) => hosts.get(e.sender)?.call(json) ?? JSON.stringify({ error: "ended" }));
  ipcMain.on(RUN_LOG, (e, text) => {
    if (typeof text === "string") hosts.get(e.sender)?.log(text);
  });
}

export class Runner {
  private readonly view: WebContentsView;
  private closed = false;

  constructor(host: RunnerHost) {
    runnerSession();
    wire();
    this.view = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        webSecurity: true,
        partition: PARTITION,
        preload: join(__dirname, "..", "preload", "runner.js"),
        // Never shown: its timers keep time anyway.
        backgroundThrottling: false,
        images: false,
        webgl: false,
        spellcheck: false,
        navigateOnDragDrop: false,
        disableDialogs: true,
      },
    });
    const c = this.view.webContents;
    // After the app's own (security.ts), which would let a page open a link.
    c.setWindowOpenHandler(() => ({ action: "deny" }));
    c.on("will-navigate", (e) => e.preventDefault());
    c.on("will-frame-navigate", (e) => {
      if (!e.isMainFrame) e.preventDefault();
    });
    c.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    c.setAudioMuted(true);
    c.on("render-process-gone", (_e, details) => {
      if (!this.closed) host.gone(details.reason);
    });
    hosts.set(c, host);
  }

  get contents(): WebContents {
    return this.view.webContents;
  }

  /** Run the program (`wrapProgram`): its value as JSON. Rejects with what it
   *  threw, or when it is closed. */
  async run(code: string): Promise<unknown> {
    const c = this.contents;
    await c.loadURL(RUNNER_PAGE);
    if (this.closed || c.isDestroyed()) throw new Error("closed");
    return c.executeJavaScript(code);
  }

  /** Done with it, whatever it is doing. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    const c = this.view.webContents;
    hosts.delete(c);
    if (c.isDestroyed()) return;
    try {
      c.forcefullyCrashRenderer();
    } catch {
      /* not running */
    }
    try {
      c.close();
    } catch (err) {
      log("browser runner not closed:", String(err));
    }
  }
}
