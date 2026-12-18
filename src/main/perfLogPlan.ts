// The performance log's arithmetic (perfLog.ts), apart from Electron so it can
// be tested: the day a moment falls on and which kept files go, a process's CPU
// from its own CPU time, a Chrome trace summed per process, the GPU time
// macOS's ioreg says each process used, and what a page may say about itself.

import { PERF_LOG_DAYS, PERF_LOG_MAX_BYTES, type PerfAnim, type PerfPageState, type PerfSend } from "../shared/desktopHost.generated";

const pad = (n: number) => String(n).padStart(2, "0");

/** The local day a moment falls on, as the log names its file ("2026-12-09"). */
export function dayOf(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The start of a day (`dayOf`), as Date.now() then. */
export function dayStart(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
}

/** A kept file's day, or null when the name isn't one of the log's. */
export function dayOfFile(name: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})\.jsonl(\.gz)?$/.exec(name);
  return m ? m[1] : null;
}

export interface KeptFile {
  name: string;
  bytes: number;
}

/** Which kept files go: the days before the last `days` (today counts), then
 *  the oldest until the rest fit in `maxBytes` — never today's. */
export function prunePlan(files: readonly KeptFile[], today: string, days = PERF_LOG_DAYS, maxBytes = PERF_LOG_MAX_BYTES): string[] {
  const start = new Date(dayStart(today));
  start.setDate(start.getDate() - (days - 1));
  const first = dayOf(start.getTime());
  const ours = files.filter((f) => dayOfFile(f.name)).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const gone = new Set(ours.filter((f) => dayOfFile(f.name)! < first).map((f) => f.name));
  let total = ours.reduce((a, f) => a + (gone.has(f.name) ? 0 : f.bytes), 0);
  for (const f of ours) {
    if (total <= maxBytes) break;
    if (gone.has(f.name) || dayOfFile(f.name) === today) continue;
    gone.add(f.name);
    total -= f.bytes;
  }
  return [...gone];
}

/** Percent of one core a process used between two readings of its CPU time
 *  (seconds since it started). Electron's own percent is an average since the
 *  last call to getAppMetrics by anyone — each call starts a new interval for
 *  every process — so two samplers would cut each other's; this isn't. */
export function cpuBetween(prev: { cum: number; at: number } | undefined, cum: number | undefined, at: number): number | null {
  if (!prev || cum === undefined || at <= prev.at) return null;
  return Math.max(0, Math.round(((cum - prev.cum) / ((at - prev.at) / 1000)) * 1000) / 10);
}

// ── Chrome traces ──────────────────────────────────────────────────────────

/** What a trace is recorded with: tasks, the DevTools timeline (paints,
 *  layouts, scripts, timers, animation frames, animations) and its frames. */
export const TRACE_CATEGORIES = ["toplevel", "devtools.timeline", "disabled-by-default-devtools.timeline.frame"];

interface TraceEvent {
  name?: string;
  ph?: string;
  pid?: number;
  tid?: number;
  ts?: number;
  dur?: number;
  args?: { name?: string; data?: Record<string, unknown> };
}

/** One process over a trace: frames it drew, paints (how many, the area, the
 *  biggest as W×H), styles and layouts and their time, animation frames and
 *  timers fired, its threads' busy time (top-level tasks, ms), the scripts that
 *  took the most (function @ host/file:line), the animations it ran. */
export interface TraceProc {
  pid: number;
  l: string;
  frames: number;
  beginFrames: number;
  commits: number;
  paints: number;
  paintPx: number;
  bigPaints: string[];
  styles: number;
  styleMs: number;
  layouts: number;
  layoutMs: number;
  raf: number;
  timers: number;
  busyMs: Record<string, number>;
  scripts: { f: string; ms: number; n: number }[];
  anims: string[];
}

const TASKS = new Set(["ThreadControllerImpl::RunTask", "RunTask"]);
const r1 = (n: number) => Math.round(n * 10) / 10;

/** Where a script came from, short: host/file (the query and path dropped). */
function scriptFile(url: unknown): string {
  if (typeof url !== "string" || !url) return "";
  try {
    const u = new URL(url);
    const file = u.pathname.split("/").pop() || u.pathname;
    return u.protocol.startsWith("http") ? `${u.host}/${file}` : `${u.protocol}${file}`;
  } catch {
    return url.split(/[?#]/)[0].split("/").pop() ?? "";
  }
}

/** A paint's size from its clip quad (x1,y1 … x4,y4). */
function paintSize(clip: unknown): { w: number; h: number } | null {
  if (!Array.isArray(clip) || clip.length < 8) return null;
  const xs = [clip[0], clip[2], clip[4], clip[6]].map(Number);
  const ys = [clip[1], clip[3], clip[5], clip[7]].map(Number);
  if (![...xs, ...ys].every(Number.isFinite)) return null;
  return { w: Math.round(Math.max(...xs) - Math.min(...xs)), h: Math.round(Math.max(...ys) - Math.min(...ys)) };
}

/** A trace (`contentTracing`'s JSON) summed per process, the busiest first;
 *  processes that did nothing are left out. `labelOf` names a process. */
export function summarizeTrace(raw: unknown, labelOf: (pid: number) => string, topScripts = 8): { secs: number; procs: TraceProc[] } {
  const events: TraceEvent[] = Array.isArray(raw)
    ? (raw as TraceEvent[])
    : Array.isArray((raw as { traceEvents?: unknown })?.traceEvents)
      ? ((raw as { traceEvents: TraceEvent[] }).traceEvents)
      : [];
  const threads = new Map<string, string>();
  const procs = new Map<number, TraceProc & { tasks: Map<number, TraceEvent[]>; paintList: { w: number; h: number }[]; fns: Map<string, { ms: number; n: number }>; animSet: Set<string> }>();
  let t0 = Infinity;
  let t1 = -Infinity;
  const proc = (pid: number) => {
    let p = procs.get(pid);
    if (!p) {
      p = {
        pid, l: labelOf(pid), frames: 0, beginFrames: 0, commits: 0, paints: 0, paintPx: 0, bigPaints: [], styles: 0, styleMs: 0, layouts: 0, layoutMs: 0, raf: 0, timers: 0, busyMs: {}, scripts: [], anims: [],
        tasks: new Map(), paintList: [], fns: new Map(), animSet: new Set(),
      };
      procs.set(pid, p);
    }
    return p;
  };
  for (const e of events) {
    if (!e || typeof e.pid !== "number") continue;
    if (e.ph === "M") {
      if (e.name === "thread_name" && typeof e.args?.name === "string") threads.set(`${e.pid}:${e.tid}`, e.args.name);
      continue;
    }
    if (typeof e.ts === "number") {
      t0 = Math.min(t0, e.ts);
      t1 = Math.max(t1, e.ts + (e.dur ?? 0));
    }
    const ms = (e.dur ?? 0) / 1000;
    const data = e.args?.data;
    switch (e.name) {
      case "DrawFrame":
        proc(e.pid).frames++;
        break;
      case "BeginFrame":
        proc(e.pid).beginFrames++;
        break;
      case "Commit":
        if (e.ph !== "E") proc(e.pid).commits++;
        break;
      case "Paint": {
        if (e.ph === "E") break;
        const p = proc(e.pid);
        p.paints++;
        const size = paintSize(data?.clip);
        if (size) {
          p.paintPx += size.w * size.h;
          p.paintList.push(size);
        }
        break;
      }
      case "UpdateLayoutTree":
        if (e.ph !== "E") {
          proc(e.pid).styles++;
          proc(e.pid).styleMs += ms;
        }
        break;
      case "Layout":
        if (e.ph !== "E") {
          proc(e.pid).layouts++;
          proc(e.pid).layoutMs += ms;
        }
        break;
      case "FireAnimationFrame":
        if (e.ph !== "E") proc(e.pid).raf++;
        break;
      case "TimerFire":
        if (e.ph !== "E") proc(e.pid).timers++;
        break;
      case "FunctionCall": {
        if (e.ph === "E") break;
        const fn = (typeof data?.functionName === "string" && data.functionName) || "(anonymous)";
        const file = scriptFile(data?.url);
        const line = typeof data?.lineNumber === "number" ? `:${data.lineNumber + 1}` : "";
        const key = file ? `${fn} @ ${file}${line}` : fn;
        const p = proc(e.pid);
        const f = p.fns.get(key) ?? { ms: 0, n: 0 };
        f.ms += ms;
        f.n++;
        p.fns.set(key, f);
        break;
      }
      case "Animation": {
        const name = data?.name;
        if (typeof name === "string" && name) proc(e.pid).animSet.add(name);
        break;
      }
      default:
        if (e.name && TASKS.has(e.name) && e.ph === "X" && typeof e.tid === "number") {
          const p = proc(e.pid);
          const list = p.tasks.get(e.tid) ?? [];
          list.push(e);
          p.tasks.set(e.tid, list);
        }
    }
  }
  const out: TraceProc[] = [];
  for (const p of procs.values()) {
    for (const [tid, list] of p.tasks) {
      // Only the outermost task counts: one nested in another is its time.
      list.sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
      let end = -Infinity;
      let busy = 0;
      for (const t of list) {
        const s = t.ts ?? 0;
        if (s < end) continue;
        end = s + (t.dur ?? 0);
        busy += (t.dur ?? 0) / 1000;
      }
      const name = threads.get(`${p.pid}:${tid}`) ?? `tid ${tid}`;
      p.busyMs[name] = r1((p.busyMs[name] ?? 0) + busy);
    }
    const { tasks: _t, paintList, fns, animSet, ...rest } = p;
    const summary: TraceProc = {
      ...rest,
      styleMs: r1(p.styleMs),
      layoutMs: r1(p.layoutMs),
      bigPaints: [...paintList].sort((a, b) => b.w * b.h - a.w * a.h).slice(0, 3).map((s) => `${s.w}x${s.h}`),
      scripts: [...fns.entries()].sort((a, b) => b[1].ms - a[1].ms).slice(0, topScripts).map(([f, v]) => ({ f, ms: r1(v.ms), n: v.n })),
      anims: [...animSet].slice(0, 20),
      busyMs: Object.fromEntries(Object.entries(p.busyMs).filter(([, v]) => v >= 0.1).sort((a, b) => b[1] - a[1]).slice(0, 6)),
    };
    const idle = !summary.frames && !summary.beginFrames && !summary.commits && !summary.paints && !summary.styles && !summary.layouts && !summary.raf && !summary.timers && !summary.scripts.length && !summary.anims.length && !Object.keys(summary.busyMs).length;
    if (!idle) out.push(summary);
  }
  const busiest = (p: TraceProc) => Object.values(p.busyMs).reduce((a, b) => a + b, 0);
  out.sort((a, b) => busiest(b) - busiest(a));
  return { secs: Number.isFinite(t0) && t1 > t0 ? r1((t1 - t0) / 1e6) : 0, procs: out };
}

// ── macOS GPU time ─────────────────────────────────────────────────────────

/** GPU time per process from `ioreg -r -c AGXDeviceUserClient -w 0` (Apple
 *  silicon): each client says which process made it ("pid 354, Mafold Helper
 *  (GPU)") and the GPU time its queues have used, in ns. */
export function parseAgx(text: string): Map<number, { name: string; ns: number }> {
  const out = new Map<number, { name: string; ns: number }>();
  let pid = -1;
  let name = "";
  let ns = 0;
  const flush = () => {
    if (pid >= 0) out.set(pid, { name, ns: (out.get(pid)?.ns ?? 0) + ns });
    pid = -1;
    name = "";
    ns = 0;
  };
  for (const line of text.split("\n")) {
    if (line.includes("+-o ")) flush();
    const c = /"IOUserClientCreator" = "pid (\d+), ([^"]*)"/.exec(line);
    if (c) {
      pid = Number(c[1]);
      name = c[2];
    }
    for (const m of line.matchAll(/"accumulatedGPUTime"=(\d+)/g)) ns += Number(m[1]);
  }
  flush();
  return out;
}

/** Percent of the GPU a process used between two readings of its GPU time. */
export function gpuBetween(prevNs: number | undefined, ns: number, ms: number): number | null {
  if (prevNs === undefined || ms <= 0 || ns < prevNs) return null;
  return r1(((ns - prevNs) / (ms * 1e6)) * 100);
}

// ── What a page says ───────────────────────────────────────────────────────

const str = (v: unknown, max: number): string | null => (typeof v === "string" ? v.slice(0, max) : null);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 10) / 10 : 0);

/** A page's `perfLog.state`, checked and cut to size, or null when it isn't one. */
export function readPerfPageState(v: unknown): PerfPageState | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const key = str(o.key, 80);
  if (!key) return null;
  const anims: PerfAnim[] = Array.isArray(o.anims)
    ? o.anims.slice(0, 40).flatMap((a): PerfAnim[] => {
        const r = a as Record<string, unknown>;
        const name = str(r?.name, 80);
        return name ? [{ name, el: str(r.el, 160) ?? "", n: num(r.n), inf: r.inf === true, ms: num(r.ms) }] : [];
      })
    : [];
  const frames = Array.isArray(o.frames)
    ? o.frames.slice(0, 20).flatMap((f) => {
        const r = f as Record<string, unknown>;
        const origin = str(r?.origin, 160);
        return origin ? [{ origin, n: num(r.n) }] : [];
      })
    : [];
  const l = (o.loaf ?? {}) as Record<string, unknown>;
  const what = str(l.what, 200);
  return {
    key,
    conv: str(o.conv, 64),
    channel: str(o.channel, 64),
    open: Array.isArray(o.open) ? o.open.slice(0, 8).flatMap((x) => (typeof x === "string" ? [x.slice(0, 160)] : [])) : [],
    visible: o.visible === true,
    focused: o.focused === true,
    liveHere: num(o.liveHere),
    liveAll: num(o.liveAll),
    anims,
    frames,
    webviews: num(o.webviews),
    nodes: num(o.nodes),
    heapMb: typeof o.heapMb === "number" && Number.isFinite(o.heapMb) ? Math.round(o.heapMb) : null,
    loaf: { n: num(l.n), ms: num(l.ms), worst: num(l.worst), ...(what ? { what } : null) },
  };
}

/** A page's finished media send (`perfLog.send`), checked like the state:
 *  what it says it is, cut to size, or null. */
export function readPerfSend(v: unknown): PerfSend | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const what = str(o.what, 80);
  if (!what || typeof o.at !== "number" || !Number.isFinite(o.at) || !Array.isArray(o.steps)) return null;
  const steps = o.steps.slice(0, 200).flatMap((x) => {
    const r = x as Record<string, unknown>;
    const name = str(r?.name, 160);
    return name ? [{ name, ms: num(r.ms) }] : [];
  });
  return { what, at: Math.round(o.at), steps, ...(o.end === "sent" || o.end === "failed" ? { end: o.end } : null) };
}
