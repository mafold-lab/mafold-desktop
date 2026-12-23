// The performance log (cap `perf-log`, flag perfPanel; ops 12-09 「你可以把日志
// 弄到非常非常详细 以及更精准的采样 然后保存7天」「这个日志1GB就都能接受」):
// what the app costs, second by second, in a folder of its own on this
// computer (userData/perf-log), a file a day — the days before today gzipped —
// PERF_LOG_DAYS of them, at most PERF_LOG_MAX_BYTES. Nothing in it leaves the
// computer. One JSON object a line; `k` says which:
//
//   s   every TICK_MS: each process — what it draws (`l`), percent of one core
//       from its own CPU time, memory (MB), wakeups a second; each window —
//       shown, focused, minimized, full screen, size, the display's refresh
//       rate; the system's idle seconds, battery, thermal state.
//   pg  a window's page, every PERF_PAGE_MS and as it is shown, hidden,
//       focused or left: where it is and what runs on it (PerfPageState).
//   tr  while the app is busy, at most every TRACE_EVERY_MS (else every
//       TRACE_IDLE_MS while a window shows): a TRACE_MS Chrome trace summed
//       per process — frames, paints and their sizes, styles and layouts,
//       main-thread time, the scripts that took it (perfLogPlan.ts).
//   g   macOS, every GPU_EVERY_MS: the share of the GPU each of the app's
//       processes, WindowServer and everything else used (Activity Monitor's
//       GPU column comes from the same counters).
//   snd a media send once it ends (ops 12-18 「写进本地log 别让我copy paste」):
//       what was sent and its size, the tap's wall clock, and each step with
//       its ms after the tap (perf.ts `traceSend`).
//   e   what happened: on and off, windows shown, hidden, focused; sleep,
//       wake, battery; a page loaded; a page or a process gone.
//
// Turned on by the main page while the flag is on (`set`), and remembered: a
// launch starts logging before the page is there.

import { execFile } from "node:child_process";
import { createReadStream, createWriteStream, type WriteStream } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { cpus, release, tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";

import { app, BaseWindow, BrowserWindow, contentTracing, powerMonitor, screen, shell as electronShell, webContents, type ProcessMetric, type WebContents } from "electron";

import { PERF_LOG_MAX_BYTES, type PerfLogInfo } from "../shared/desktopHost.generated";
import { loader, versionWith } from "../loader/handle";
import { log } from "./log";
import { cpuBetween, dayOf, dayOfFile, dayStart, gpuBetween, parseAgx, prunePlan, readPerfPageState, readPerfSend, summarizeTrace, TRACE_CATEGORIES, type KeptFile } from "./perfLogPlan";
import { drawnKind, siteOf } from "./processMetrics";
import type { Shell } from "./shell";

const TICK_MS = 1000;
/** A trace while the app is busy: its processes together over TRACE_BUSY
 *  percent of one core, averaged over the last BUSY_TICKS seconds. */
const TRACE_MS = 2000;
/** One after another while busy (ops 12-18 「30 秒才录一段 2 秒…*个15」: a
 *  flicker lasts a frame, so a trace every 30 s almost never had it). */
const TRACE_EVERY_MS = TRACE_MS;
const TRACE_IDLE_MS = 10 * 60_000;
const TRACE_BUSY = 15;
const BUSY_TICKS = 5;
/** A trace bigger than this isn't read: parsing it would hold the shell's
 *  main thread longer than a window can wait. */
const TRACE_MAX_BYTES = 32 * 1024 * 1024;
const GPU_EVERY_MS = 15_000;
const PRUNE_EVERY_MS = 3600_000;
const CORES = Math.max(1, cpus().length);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class PerfLog {
  private readonly dir: string;
  private on = false;
  private out: WriteStream | null = null;
  private day = "";
  /** Bytes in today's file, and in the other days kept. */
  private written = 0;
  private kept = 0;
  private full = false;
  private timers: NodeJS.Timeout[] = [];
  private cpuPrev = new Map<number, { cum: number; at: number }>();
  private gpuPrev: { at: number; by: Map<number, { name: string; ns: number }> } | null = null;
  private busy: number[] = [];
  private tracing = false;
  private lastTrace = 0;
  private watched = new WeakSet<BaseWindow>();
  /** Lines from before the file is open (just turned on): written to it first. */
  private pending: string[] = [];

  constructor(
    private readonly shell: Shell,
    userData: string,
  ) {
    this.dir = join(userData, "perf-log");
    this.listen();
    void readFile(join(this.dir, "on.json"), "utf8").then(
      (s) => {
        if ((JSON.parse(s) as { on?: unknown }).on === true) void this.start();
      },
      () => {},
    );
  }

  /** From the main page: the flag is on (or off). Remembered for the next launch. */
  set(on: boolean): void {
    if (on === this.on) return;
    void mkdir(this.dir, { recursive: true })
      .then(() => writeFile(join(this.dir, "on.json"), JSON.stringify({ on })))
      .catch((err) => log("perf log: on/off not kept:", err));
    if (on) void this.start();
    else this.stop();
  }

  /** A window's page says where it is and what runs on it. */
  state(sender: WebContents, v: unknown): void {
    if (!this.on) return;
    const st = readPerfPageState(v);
    if (st) this.write({ t: Date.now(), k: "pg", w: this.windowOf(sender), ...st });
  }

  /** A window's page finished a media send. */
  send(sender: WebContents, v: unknown): void {
    if (!this.on) return;
    const t = readPerfSend(v);
    if (t) this.write({ t: Date.now(), k: "snd", w: this.windowOf(sender), ...t });
  }

  async info(): Promise<PerfLogInfo> {
    const files = await this.files();
    const days = [...new Set(files.map((f) => dayOfFile(f.name)!))].sort();
    return { on: this.on, bytes: files.reduce((a, f) => a + f.bytes, 0), days: days.length, since: days.length ? dayStart(days[0]) : null };
  }

  /** The folder, in Finder / Explorer. */
  show(): void {
    void mkdir(this.dir, { recursive: true }).then(() => electronShell.openPath(this.dir));
  }

  private async start(): Promise<void> {
    if (this.on) return;
    this.on = true;
    this.write({
      t: Date.now(),
      k: "e",
      ev: "on",
      app: versionWith(app.getVersion(), loader()?.rev ?? 0),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      os: process.platform,
      osv: release(),
      arch: process.arch,
      cores: CORES,
      web: this.shell.cfg.webOrigin,
    });
    try {
      await mkdir(this.dir, { recursive: true });
      await this.tidy();
    } catch (err) {
      log("perf log: folder not ready:", err);
    }
    if (!this.on) return;
    this.open(dayOf(Date.now()))?.end();
    this.timers = [
      setInterval(() => this.tick(), TICK_MS),
      setInterval(() => void this.tidy().catch(() => {}), PRUNE_EVERY_MS),
      ...(process.platform === "darwin" ? [setInterval(() => void this.gpu(), GPU_EVERY_MS)] : []),
    ];
    for (const t of this.timers) t.unref();
  }

  private stop(): void {
    if (!this.on) return;
    this.write({ t: Date.now(), k: "e", ev: "off" });
    this.on = false;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.out?.end();
    this.out = null;
    this.pending = [];
    this.cpuPrev.clear();
    this.gpuPrev = null;
    this.busy = [];
  }

  /** Today's file, appended to; the one before is handed back to be closed. */
  private open(day: string): WriteStream | null {
    const before = this.out;
    this.day = day;
    const path = join(this.dir, `${day}.jsonl`);
    this.written = 0;
    this.full = false;
    void stat(path).then((s) => (this.written += s.size), () => {});
    this.out = createWriteStream(path, { flags: "a" });
    this.out.on("error", (err) => log("perf log: write failed:", err));
    for (const line of this.pending.splice(0)) this.append(line);
    return before;
  }

  private write(o: Record<string, unknown>): void {
    if (!this.on) return;
    const line = JSON.stringify(o) + "\n";
    if (this.out) this.append(line);
    else if (this.pending.length < 200) this.pending.push(line);
  }

  private append(line: string): void {
    if (!this.out) return;
    const bytes = Buffer.byteLength(line);
    if (this.kept + this.written + bytes > PERF_LOG_MAX_BYTES) {
      // Today alone filled it (the older days already went): nothing more today.
      if (!this.full) log("perf log: full for today");
      this.full = true;
      return;
    }
    this.out.write(line);
    this.written += bytes;
  }

  /** The log's files, with their sizes. */
  private async files(): Promise<KeptFile[]> {
    const names = await readdir(this.dir).catch(() => [] as string[]);
    const out: KeptFile[] = [];
    for (const name of names) {
      if (!dayOfFile(name)) continue;
      const s = await stat(join(this.dir, name)).catch(() => null);
      if (s) out.push({ name, bytes: s.size });
    }
    return out;
  }

  /** The days before today gzipped, what is past keeping gone, and the size
   *  of what is kept counted again. */
  private async tidy(): Promise<void> {
    const today = dayOf(Date.now());
    for (const f of await this.files()) {
      // Never the file being written (just past midnight it is still yesterday's).
      if (!f.name.endsWith(".jsonl") || dayOfFile(f.name) === today || (this.out && dayOfFile(f.name) === this.day)) continue;
      const from = join(this.dir, f.name);
      try {
        await pipeline(createReadStream(from), createGzip(), createWriteStream(`${from}.gz`));
        await rm(from);
      } catch (err) {
        log("perf log: gzip failed:", f.name, err);
      }
    }
    const files = await this.files();
    for (const name of prunePlan(files, today)) await rm(join(this.dir, name), { force: true });
    const left = await this.files();
    this.kept = left.filter((f) => dayOfFile(f.name) !== today).reduce((a, f) => a + f.bytes, 0);
  }

  /** What draws in each process: the shell's own, the GPU's, a window's page
   *  ("page", "chat:<conv>", "desk"), a site's tab ("site:<host>"), a frame
   *  of a page in a process of its own ("frame:<host>"), or a helper. */
  private labels(metrics: readonly ProcessMetric[]): Map<number, string> {
    const by = new Map<number, Set<string>>();
    const add = (pid: number, l: string) => {
      if (pid > 0) (by.get(pid) ?? by.set(pid, new Set()).get(pid)!).add(l);
    };
    for (const c of webContents.getAllWebContents()) {
      if (c.isDestroyed()) continue;
      const kind = drawnKind(this.shell, c);
      const pid = c.getOSProcessId();
      if (kind === "chat") {
        const t = this.shell.chats?.targetOf(c);
        add(pid, t ? `chat:${t.conv}${t.channel ? `/${t.channel}` : ""}` : "chat");
      } else if (kind === "site") add(pid, `site:${siteOf(c.getURL()) ?? "?"}`);
      else if (kind === "other") add(pid, `other:${c.getType()}`);
      else add(pid, kind);
      try {
        for (const f of c.mainFrame.framesInSubtree) {
          if (f.osProcessId === pid) continue;
          let host = "?";
          try {
            const u = new URL(f.url);
            host = u.protocol.startsWith("http") ? u.host : u.protocol.replace(":", "");
          } catch {
            /* a frame with no address yet */
          }
          add(f.osProcessId, `frame:${host}`);
        }
      } catch {
        /* the page went while we looked */
      }
    }
    const out = new Map<number, string>();
    for (const m of metrics) {
      const drawn = by.get(m.pid);
      const l =
        m.type === "Browser" ? "main" : m.type === "GPU" ? "gpu" : drawn ? [...drawn].join("+") : m.type === "Utility" ? `utility:${m.serviceName ?? m.name ?? ""}` : m.type.toLowerCase();
      out.set(m.pid, l);
    }
    return out;
  }

  /** A window as the log names it: "main", "chat:<conv>", "desk", or its id. */
  private windowLabel(w: BaseWindow): string {
    if (w === this.shell.window) return "main";
    if (w instanceof BrowserWindow) {
      const c = w.webContents;
      const t = this.shell.chats?.targetOf(c);
      if (t) return `chat:${t.conv}${t.channel ? `/${t.channel}` : ""}`;
      if (this.shell.desk?.owns(c)) return "desk";
    }
    return `window:${w.id}`;
  }

  /** The window a page is in. */
  private windowOf(c: WebContents): string {
    if (c === this.shell.page) return "main";
    const t = this.shell.chats?.targetOf(c);
    if (t) return `chat:${t.conv}${t.channel ? `/${t.channel}` : ""}`;
    return this.shell.desk?.owns(c) ? "desk" : `contents:${c.id}`;
  }

  private tick(): void {
    if (!this.on) return;
    const at = Date.now();
    const day = dayOf(at);
    if (day !== this.day) {
      this.write({ t: at, k: "e", ev: "day", next: day });
      // Yesterday's file is gzipped once all of it is written.
      const before = this.open(day);
      const tidy = () => void this.tidy().catch(() => {});
      if (before) before.end(tidy);
      else tidy();
    }
    let total = 0;
    try {
      const metrics = app.getAppMetrics();
      const labels = this.labels(metrics);
      const seen = new Set<number>();
      const p = metrics.map((m) => {
        seen.add(m.pid);
        const cum = m.cpu.cumulativeCPUUsage;
        const cpu = cpuBetween(this.cpuPrev.get(m.pid), cum, at) ?? Math.round(m.cpu.percentCPUUsage * CORES * 10) / 10;
        if (cum !== undefined) this.cpuPrev.set(m.pid, { cum, at });
        total += cpu;
        return { pid: m.pid, l: labels.get(m.pid) ?? m.type, cpu, mb: Math.round(m.memory.workingSetSize / 1024), wk: m.cpu.idleWakeupsPerSecond };
      });
      for (const pid of [...this.cpuPrev.keys()]) if (!seen.has(pid)) this.cpuPrev.delete(pid);
      const w = BaseWindow.getAllWindows()
        .filter((x) => !x.isDestroyed())
        .map((x) => {
          this.watch(x);
          const b = x.getBounds();
          let hz = 0;
          try {
            hz = screen.getDisplayMatching(b).displayFrequency;
          } catch {
            /* no display yet */
          }
          return { l: this.windowLabel(x), vis: +x.isVisible(), foc: +x.isFocused(), min: +x.isMinimized(), fs: +x.isFullScreen(), w: b.width, h: b.height, hz };
        });
      this.write({
        t: at,
        k: "s",
        cpu: Math.round(total * 10) / 10,
        p,
        w,
        idle: powerMonitor.getSystemIdleTime(),
        bat: +powerMonitor.isOnBatteryPower(),
        ...(process.platform === "darwin" ? { th: powerMonitor.getCurrentThermalState() } : null),
      });
      this.busy.push(total);
      if (this.busy.length > BUSY_TICKS) this.busy.shift();
    } catch (err) {
      log("perf log: sample failed:", err);
    }
    const avg = this.busy.reduce((a, b) => a + b, 0) / Math.max(1, this.busy.length);
    const shown = BaseWindow.getAllWindows().some((x) => !x.isDestroyed() && x.isVisible() && !x.isMinimized());
    if (!this.tracing && ((avg >= TRACE_BUSY && at - this.lastTrace >= TRACE_EVERY_MS) || (shown && at - this.lastTrace >= TRACE_IDLE_MS))) {
      void this.trace(avg >= TRACE_BUSY ? "busy" : "every");
    }
  }

  /** A window's comings and goings, once each. */
  private watch(w: BaseWindow): void {
    if (this.watched.has(w)) return;
    this.watched.add(w);
    for (const ev of ["show", "hide", "minimize", "restore", "focus", "blur", "enter-full-screen", "leave-full-screen"] as const) {
      w.on(ev as "show", () => {
        if (!w.isDestroyed()) this.write({ t: Date.now(), k: "e", ev: `window-${ev}`, w: this.windowLabel(w) });
      });
    }
  }

  private listen(): void {
    const note = (ev: string, more?: Record<string, unknown>) => this.write({ t: Date.now(), k: "e", ev, ...more });
    for (const ev of ["suspend", "resume", "lock-screen", "unlock-screen", "on-ac", "on-battery", "user-did-become-active", "user-did-resign-active"] as const) {
      powerMonitor.on(ev as "suspend", () => note(ev));
    }
    powerMonitor.on("thermal-state-change", (d: { state: string }) => note("thermal", { state: d.state }));
    powerMonitor.on("speed-limit-change", (d: { limit: number }) => note("speed-limit", { limit: d.limit }));
    app.on("render-process-gone", (_e, c, d) => note("page-gone", { w: this.windowOf(c), reason: d.reason, code: d.exitCode }));
    app.on("child-process-gone", (_e, d) => note("process-gone", { type: d.type, reason: d.reason, code: d.exitCode, name: d.name ?? d.serviceName ?? "" }));
    app.on("web-contents-created", (_e, c) => {
      c.on("did-finish-load", () => {
        if (!this.on || c.isDestroyed()) return;
        const kind = drawnKind(this.shell, c);
        // Our own page says where; a site, its site alone.
        let where = "";
        try {
          const u = new URL(c.getURL());
          where = kind === "site" ? u.host : u.origin === this.shell.cfg.webOrigin ? u.pathname : u.host;
        } catch {
          /* no address */
        }
        note("loaded", { kind, w: this.windowOf(c), where });
      });
    });
  }

  /** TRACE_MS of a Chrome trace, summed per process (perfLogPlan.ts). */
  private async trace(why: string): Promise<void> {
    this.tracing = true;
    this.lastTrace = Date.now();
    const at = Date.now();
    try {
      await contentTracing.startRecording({ included_categories: TRACE_CATEGORIES });
    } catch (err) {
      // Someone else is tracing (only one trace at a time): skip this one.
      this.write({ t: at, k: "tr", why, skipped: String(err).slice(0, 120) });
      this.tracing = false;
      return;
    }
    let path = "";
    try {
      await sleep(TRACE_MS);
      path = await contentTracing.stopRecording(join(tmpdir(), `mafold-perf-${process.pid}-${at}.json`));
      const size = (await stat(path)).size;
      if (size > TRACE_MAX_BYTES) {
        this.write({ t: at, k: "tr", why, skipped: `${Math.round(size / 1048576)} MB` });
        return;
      }
      const labels = this.labels(app.getAppMetrics());
      const sum = summarizeTrace(JSON.parse(await readFile(path, "utf8")), (pid) => labels.get(pid) ?? `pid:${pid}`);
      this.write({ t: at, k: "tr", why, ...sum });
    } catch (err) {
      log("perf log: trace failed:", err);
    } finally {
      if (path) void rm(path, { force: true });
      this.tracing = false;
    }
  }

  /** The GPU's time since the last look, per process (macOS, Apple silicon). */
  private async gpu(): Promise<void> {
    if (!this.on) return;
    const text = await new Promise<string>((resolve) =>
      execFile("/usr/sbin/ioreg", ["-r", "-c", "AGXDeviceUserClient", "-w", "0"], { maxBuffer: 64 * 1024 * 1024, timeout: 5000 }, (err, out) => resolve(err ? "" : out)),
    );
    if (!text) return;
    const at = Date.now();
    const by = parseAgx(text);
    const prev = this.gpuPrev;
    this.gpuPrev = { at, by };
    if (!prev) return;
    const ms = at - prev.at;
    const metrics = app.getAppMetrics();
    const ours = new Set(metrics.map((m) => m.pid));
    const labels = this.labels(metrics);
    let appPct = 0;
    let ws = 0;
    let other = 0;
    const rows: { pid: number; l: string; gpu: number }[] = [];
    for (const [pid, v] of by) {
      const pct = gpuBetween(prev.by.get(pid)?.ns, v.ns, ms);
      if (pct === null || pct <= 0) continue;
      if (ours.has(pid)) {
        appPct += pct;
        rows.push({ pid, l: labels.get(pid) ?? v.name, gpu: pct });
      } else if (v.name === "WindowServer") ws += pct;
      else other += pct;
    }
    const r1 = (n: number) => Math.round(n * 10) / 10;
    this.write({ t: at, k: "g", secs: Math.round(ms / 100) / 10, app: r1(appPct), ws: r1(ws), other: r1(other), p: rows.sort((a, b) => b.gpu - a.gpu) });
  }
}
