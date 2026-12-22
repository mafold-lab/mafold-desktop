// The files the page handed the shell to save, so that a Download already done
// can show where it went (ops 11-30 «已经下载过的 就别重复放download 放show in
// finder | save as 两个»; cap `download-files`).
//
// The page fetches a Download's bytes itself (mafold-web lib/statusIsland.ts)
// and hands the finished file over as a `blob:` link; `guardDownloads` puts it
// in Downloads and tells this which link became which file. The page then asks
// `waitFor(link)` and keeps the token it gets: never a path. With the token it
// can only ask for that file to be shown in its folder, copied where the
// person picks in the system's own dialog, or whether it is still there.
//
// Kept in userData across launches, newest MAX_KEPT. Pure except for the file
// read/write at the edges, like windowCorners.ts.

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { log } from "./log";

/** In userData, beside window-state.json. */
const file = (dir: string) => join(dir, "saved-files.json");

/** The most remembered: past it, the oldest are forgotten (their buttons say Download again). */
export const MAX_KEPT = 500;
/** How long a hand-over's result waits for the page to ask for it. */
export const ANSWER_KEPT_MS = 120_000;

interface Saved {
  path: string;
  at: number;
  /** For this launch only: an incognito tab's, never written down. */
  fleeting?: true;
}

/** A token is 32 hex: what the page holds, and all it can name. */
export const isSavedToken = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);

export class SavedFiles {
  private byToken = new Map<string, Saved>();
  /** A hand-over's answer (token, or null: it didn't save), until asked. */
  private answers = new Map<string, { token: string | null; at: number }>();
  private waiting = new Map<string, Array<(token: string | null) => void>>();

  constructor(
    private readonly dir: string | null,
    private readonly now: () => number = Date.now,
    private readonly exists: (path: string) => boolean = existsSync,
  ) {
    if (!dir) return;
    try {
      const raw = JSON.parse(readFileSync(file(dir), "utf8")) as Record<string, Saved>;
      for (const [t, s] of Object.entries(raw)) {
        if (isSavedToken(t) && typeof s?.path === "string" && typeof s.at === "number") this.byToken.set(t, { path: s.path, at: s.at });
      }
    } catch {
      /* none yet, or unreadable: start empty */
    }
  }

  /** `link` was saved at `path`. */
  saved(link: string, path: string): string {
    const token = this.keep(path);
    this.answer(link, token);
    return token;
  }

  /** A token for the file at `path`; past this launch only if `remember`. */
  keep(path: string, remember = true): string {
    const token = randomBytes(16).toString("hex");
    this.byToken.set(token, { path, at: this.now(), ...(remember ? {} : { fleeting: true as const }) });
    while (this.byToken.size > MAX_KEPT) {
      const oldest = this.byToken.keys().next().value as string;
      this.byToken.delete(oldest);
    }
    this.persist();
    return token;
  }

  /** `link` was handed over but not saved (cancelled, interrupted). */
  failed(link: string): void {
    this.answer(link, null);
  }

  /** The token `link` became, once it has; null if it didn't save or nothing
   *  came of it within `ms`. */
  waitFor(link: string, ms: number): Promise<string | null> {
    this.prune();
    const had = this.answers.get(link);
    if (had) {
      this.answers.delete(link);
      return Promise.resolve(had.token);
    }
    return new Promise((resolve) => {
      const list = this.waiting.get(link) ?? [];
      const timer = setTimeout(() => {
        const left = (this.waiting.get(link) ?? []).filter((r) => r !== done);
        if (left.length) this.waiting.set(link, left);
        else this.waiting.delete(link);
        resolve(null);
      }, ms);
      const done = (token: string | null) => {
        clearTimeout(timer);
        resolve(token);
      };
      list.push(done);
      this.waiting.set(link, list);
    });
  }

  /** Where `token`'s file is, if it is still there. A file moved or deleted is
   *  forgotten: its buttons say Download again. */
  pathOf(token: string): string | null {
    const s = this.byToken.get(token);
    if (!s) return null;
    if (this.exists(s.path)) return s.path;
    this.byToken.delete(token);
    this.persist();
    return null;
  }

  private answer(link: string, token: string | null): void {
    const list = this.waiting.get(link);
    if (list?.length) {
      this.waiting.delete(link);
      for (const r of list) r(token);
      return;
    }
    this.answers.set(link, { token, at: this.now() });
  }

  private prune(): void {
    const old = this.now() - ANSWER_KEPT_MS;
    for (const [k, v] of this.answers) if (v.at < old) this.answers.delete(k);
  }

  private persist(): void {
    if (!this.dir) return;
    try {
      writeFileSync(file(this.dir), JSON.stringify(Object.fromEntries([...this.byToken].filter(([, s]) => !s.fleeting))));
    } catch (e) {
      log("saved-files write failed:", String(e));
    }
  }
}
