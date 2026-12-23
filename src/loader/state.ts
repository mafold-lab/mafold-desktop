// Which bundles this computer has, and how their starts went:
//
//   <userData>/js/state.json   {"binary":"0.1.47","revs":[{"rev":3,"tries":0}],"bad":[2]}
//   <userData>/js/<rev>.js     the signed file, as downloaded (bundle.ts)
//   <userData>/js/<rev>/       the files Chromium reads by path, written out at
//                              each start from the signed one
//
// A start is counted BEFORE the bundle runs and the count goes back to 0 once
// it has been up a while (index.ts): a start that dies can't count itself
// afterwards. TRIES starts without that and the revision is bad for good — the
// one before it runs next, then the JavaScript inside the binary.
//
// The bundles belong to the binary that downloaded them: another version finds
// them gone. Its own JavaScript may be newer than theirs, and its native half
// may not be the one they were built against.
//
// Files only, no Electron: test/loader.spec.ts.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const TRIES = 2;
/** The newest and the one to fall back to. */
const KEEP = 2;

export interface Rev {
  rev: number;
  /** Starts since it last stayed up. */
  tries: number;
}

export interface State {
  binary: string;
  /** Newest first. */
  revs: Rev[];
  bad: number[];
}

const isRev = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0;

export class Store {
  readonly dir: string;
  state: State;

  constructor(userData: string, binary: string) {
    this.dir = join(userData, "js");
    this.state = this.read(binary);
  }

  file = (rev: number) => join(this.dir, `${rev}.js`);
  folder = (rev: number) => join(this.dir, String(rev));

  private read(binary: string): State {
    const fresh: State = { binary, revs: [], bad: [] };
    let s: Partial<State> | null = null;
    try {
      s = JSON.parse(readFileSync(join(this.dir, "state.json"), "utf8")) as Partial<State> | null;
    } catch {
      /* none yet, or torn: start over */
    }
    if (s?.binary !== binary || !Array.isArray(s.revs) || !Array.isArray(s.bad)) {
      rmSync(this.dir, { recursive: true, force: true });
      return fresh;
    }
    return {
      binary,
      revs: s.revs.filter((r) => isRev(r?.rev)).map((r) => ({ rev: r.rev, tries: Number(r.tries) || 0 })).sort((a, b) => b.rev - a.rev),
      bad: s.bad.filter(isRev),
    };
  }

  private write(): void {
    mkdirSync(this.dir, { recursive: true });
    const file = join(this.dir, "state.json");
    writeFileSync(`${file}.tmp`, JSON.stringify(this.state));
    renameSync(`${file}.tmp`, file);
  }

  /** The newest revision still trusted, its start counted; null: none is. */
  next(): number | null {
    for (;;) {
      const r = this.state.revs[0];
      if (!r) return null;
      if (r.tries >= TRIES) {
        this.fail(r.rev);
        continue;
      }
      r.tries++;
      this.write();
      return r.rev;
    }
  }

  /** `rev` stayed up. */
  ok(rev: number): void {
    const r = this.state.revs.find((x) => x.rev === rev);
    if (!r || r.tries === 0) return;
    r.tries = 0;
    this.write();
  }

  /** `rev` is never run again, nor downloaded. */
  fail(rev: number): void {
    this.state.revs = this.state.revs.filter((r) => r.rev !== rev);
    this.state.bad = [...this.state.bad.filter((n) => n !== rev), rev].slice(-20);
    this.write();
    this.drop(rev);
  }

  /** A checked download: the next start runs it. */
  add(rev: number, raw: Buffer): void {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(`${this.file(rev)}.tmp`, raw);
    renameSync(`${this.file(rev)}.tmp`, this.file(rev));
    this.state.revs = [{ rev, tries: 0 }, ...this.state.revs.filter((r) => r.rev !== rev)].sort((a, b) => b.rev - a.rev);
    const gone = this.state.revs.splice(KEEP);
    this.write();
    for (const r of gone) this.drop(r.rev);
  }

  private drop(rev: number): void {
    rmSync(this.file(rev), { force: true });
    rmSync(this.folder(rev), { recursive: true, force: true });
  }
}
