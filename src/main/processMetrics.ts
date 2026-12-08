// What each of the app's processes costs (cap `process-metrics`), for
// Settings ▸ Performance (flag perfPanel, ops 12-07). Electron counts the
// processes (`app.getAppMetrics`); which of them is which comes from the
// contents each one draws. A site's tab is named by its site alone: the page
// never learns what page a tab is on from here.

import { cpus } from "node:os";

import { app, webContents, type ProcessMetric, type WebContents } from "electron";

import { PROCESS_SAMPLE_MS, PROCESS_SAMPLES_KEPT, type ProcessRow, type ProcessSample } from "../shared/desktopHost.generated";
import { log } from "./log";
import type { Shell } from "./shell";

/** One drawn contents: the process it runs in and what it is. */
export interface DrawnContents {
  pid: number;
  kind: "page" | "chat" | "desk" | "site" | "other";
  site?: string;
  /** A conversation's own window: which. */
  conv?: string;
  channel?: string;
}

/** When one process draws several contents, the row is named by the first of
 *  these it draws (a site sharing a renderer with the page is the page's). */
const RANK: DrawnContents["kind"][] = ["page", "chat", "desk", "site", "other"];

/** Electron hands each process's CPU as a share of the whole machine (it
 *  divides by the processor count, electron_api_app.cc); a row says percent of
 *  one core, as Activity Monitor and top do. On ops's 10-core Mac Electron's
 *  3.2 was 32 (12-08). */
const CORES = Math.max(1, cpus().length);

/** The rows, biggest memory first. */
export function processRows(metrics: readonly Pick<ProcessMetric, "pid" | "type" | "cpu" | "memory">[], drawn: readonly DrawnContents[], cores: number): ProcessRow[] {
  return metrics
    .map((m): ProcessRow => {
      const cpu = Math.round(m.cpu.percentCPUUsage * cores * 10) / 10;
      const memoryKb = m.memory.workingSetSize;
      if (m.type === "Browser") return { pid: m.pid, kind: "main", cpu, memoryKb };
      if (m.type === "GPU") return { pid: m.pid, kind: "gpu", cpu, memoryKb };
      const own = drawn.filter((d) => d.pid === m.pid);
      const kind = RANK.find((k) => own.some((d) => d.kind === k)) ?? "other";
      const sites = kind === "site" ? [...new Set(own.flatMap((d) => (d.site ? [d.site] : [])))] : [];
      const chat = kind === "chat" ? own.find((d) => d.kind === "chat" && d.conv) : undefined;
      return {
        pid: m.pid,
        kind,
        ...(sites.length ? { site: sites.join(", ") } : null),
        ...(chat ? { conv: chat.conv, ...(chat.channel ? { channel: chat.channel } : null) } : null),
        cpu,
        memoryKb,
      };
    })
    .sort((a, b) => b.memoryKb - a.memoryKb);
}

export function siteOf(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.host : undefined;
  } catch {
    return undefined;
  }
}

export function drawnKind(shell: Shell, c: WebContents): DrawnContents["kind"] {
  if (c === shell.page) return "page";
  if (shell.chats?.owns(c)) return "chat";
  if (shell.desk?.owns(c)) return "desk";
  return c.getType() === "webview" ? "site" : "other";
}

export function readProcessRows(shell: Shell): ProcessRow[] {
  const drawn = webContents
    .getAllWebContents()
    .filter((c) => !c.isDestroyed())
    .map((c): DrawnContents => {
      const kind = drawnKind(shell, c);
      const site = kind === "site" ? siteOf(c.getURL()) : undefined;
      const chat = kind === "chat" ? shell.chats?.targetOf(c) : null;
      return { pid: c.getOSProcessId(), kind, ...(site ? { site } : null), ...(chat ? chat : null) };
    });
  return processRows(app.getAppMetrics(), drawn, CORES);
}

/** Samples the processes every PROCESS_SAMPLE_MS from launch and keeps the last
 *  PROCESS_SAMPLES_KEPT (an hour) — a few numbers each, whether or not anyone
 *  ever opens Settings ▸ Performance. */
export class ProcessSampler {
  private samples: ProcessSample[] = [];

  constructor(shell: Shell) {
    setInterval(() => {
      try {
        this.samples.push({ at: Date.now(), rows: readProcessRows(shell) });
        if (this.samples.length > PROCESS_SAMPLES_KEPT) this.samples.shift();
      } catch (err) {
        log("process sample failed:", err);
      }
    }, PROCESS_SAMPLE_MS).unref();
  }

  history(): ProcessSample[] {
    return [...this.samples];
  }
}
