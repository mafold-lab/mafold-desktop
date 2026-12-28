// The passwords Mafold's browser keeps (cap `site-logins`, ops 12-22 «password
// 的记忆和填充»): one sealed file a browser profile, `site-logins/<profile>` in
// the app's data, on this computer only. Each holds the logins saved here, the
// ones brought in from Chrome beside them (kept in step: each time they come in
// they replace what that Chrome profile gave before), what was removed here, and
// the sites never to ask about.
//
// A file that is there and doesn't open (another Mac's Keychain, a damaged one)
// is left exactly as it is: nothing is read from it and nothing written over it.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { log } from "../log";
import { matches } from "./match";

/** Electron's safeStorage, as this needs it. */
export interface Sealer {
  ready(): boolean;
  seal(text: string): Buffer;
  open(sealed: Buffer): string;
}

/** A login, password and all: never leaves the main process but into the
 *  sign-in form it is for. Times in ms. */
export interface Login {
  /** Where it was saved: `https://github.com`. */
  origin: string;
  user: string;
  pass: string;
  /** When this password was set. */
  modified: number;
  used: number;
}
export interface KeptLogin extends Login {
  id: string;
  from: "mafold" | "chrome";
}

interface File {
  own: Login[];
  brought: Record<string, Login[]>;
  /** Taken out here, by id: one brought in with no newer password stays out. */
  gone: Record<string, number>;
  never: string[];
}

const empty = (): File => ({ own: [], brought: {}, gone: {}, never: [] });
const isLogin = (v: unknown): v is Login => {
  const l = v as Partial<Login> | null;
  return !!l && typeof l.origin === "string" && typeof l.user === "string" && typeof l.pass === "string" && typeof l.modified === "number" && typeof l.used === "number";
};
const loginsIn = (v: unknown): Login[] => (Array.isArray(v) ? v.filter(isLogin) : []);

/** One account on one site is one login, wherever it came from. */
export const loginId = (l: Pick<Login, "origin" | "user">): string => createHash("sha256").update(`${l.origin}\0${l.user}`).digest("hex").slice(0, 16);

export class LoginStore {
  private readonly held = new Map<string, File>();

  constructor(
    private readonly dir: string,
    private readonly sealer: Sealer,
    private readonly now: () => number = Date.now,
  ) {}

  private path(profile: string): string {
    return join(this.dir, profile);
  }

  /** Null: this computer can't seal, or the file doesn't open. */
  private read(profile: string): File | null {
    const had = this.held.get(profile);
    if (had) return had;
    if (!this.sealer.ready()) return null;
    const file = this.path(profile);
    let out = empty();
    if (existsSync(file)) {
      try {
        const raw = JSON.parse(this.sealer.open(readFileSync(file))) as Partial<File>;
        out = {
          own: loginsIn(raw.own),
          brought: Object.fromEntries(Object.entries(raw.brought ?? {}).map(([s, l]) => [s, loginsIn(l)])),
          gone: Object.fromEntries(Object.entries(raw.gone ?? {}).filter(([, at]) => typeof at === "number")),
          never: Array.isArray(raw.never) ? raw.never.filter((x): x is string => typeof x === "string") : [],
        };
      } catch (err) {
        // The error's kind only: its words could quote what was in the file.
        log(`site logins of ${profile} don't open:`, err instanceof Error ? err.name : "error");
        return null;
      }
    }
    this.held.set(profile, out);
    return out;
  }

  /** Change a profile's file: on disk first, so what is held is what is kept. */
  private write(profile: string, change: (f: File) => File): boolean {
    const f = this.read(profile);
    if (!f) return false;
    const next = change(f);
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const file = this.path(profile);
      writeFileSync(`${file}.next`, this.sealer.seal(JSON.stringify(next)), { mode: 0o600 });
      renameSync(`${file}.next`, file);
      this.held.set(profile, next);
      return true;
    } catch (err) {
      log(`site logins of ${profile} not saved:`, err instanceof Error ? err.name : "error");
      return false;
    }
  }

  /** Every login of a profile, one an account: the newest password of it. */
  all(profile: string): KeptLogin[] {
    const f = this.read(profile);
    if (!f) return [];
    const by = new Map<string, KeptLogin>();
    const add = (l: Login, from: KeptLogin["from"]) => {
      const id = loginId(l);
      const had = by.get(id);
      const used = Math.max(l.used, had?.used ?? 0);
      by.set(id, had && had.modified >= l.modified ? { ...had, used } : { ...l, id, from, used });
    };
    for (const l of f.own) add(l, "mafold");
    for (const list of Object.values(f.brought)) for (const l of list) if ((f.gone[loginId(l)] ?? 0) < l.modified || !(loginId(l) in f.gone)) add(l, "chrome");
    return [...by.values()];
  }

  get(profile: string, id: string): KeptLogin | undefined {
    return this.all(profile).find((l) => l.id === id);
  }

  /** What may go in a form at `url`: used last first. */
  forPage(profile: string, url: string): KeptLogin[] {
    return this.all(profile)
      .filter((l) => matches(l.origin, url))
      .sort((a, b) => b.used - a.used || b.modified - a.modified || a.user.localeCompare(b.user));
  }

  save(profile: string, origin: string, user: string, pass: string): boolean {
    const at = this.now();
    const id = loginId({ origin, user });
    return this.write(profile, (f) => {
      // Saved just now is the newest there is, whatever clock Chrome's went by.
      const l: Login = { origin, user, pass, modified: Math.max(at, ...Object.values(f.brought).flat().filter((x) => loginId(x) === id).map((x) => x.modified)), used: at };
      const { [id]: _back, ...gone } = f.gone;
      return { ...f, own: [...f.own.filter((x) => loginId(x) !== id), l], gone };
    });
  }

  used(profile: string, id: string): void {
    const l = this.get(profile, id);
    if (!l) return;
    const at = this.now();
    const mark = (x: Login) => (loginId(x) === id ? { ...x, used: at } : x);
    this.write(profile, (f) => ({ ...f, own: f.own.map(mark), brought: Object.fromEntries(Object.entries(f.brought).map(([s, list]) => [s, list.map(mark)])) }));
  }

  remove(profile: string, id: string): boolean {
    if (!this.get(profile, id)) return false;
    return this.write(profile, (f) => {
      const newest = Math.max(this.now(), ...Object.values(f.brought).flat().filter((l) => loginId(l) === id).map((l) => l.modified));
      return { ...f, own: f.own.filter((l) => loginId(l) !== id), gone: { ...f.gone, [id]: newest } };
    });
  }

  // ── sites never to ask about ──────────────────────────────────────────────

  never(profile: string): string[] {
    return [...(this.read(profile)?.never ?? [])];
  }
  setNever(profile: string, origin: string, on: boolean): boolean {
    return this.write(profile, (f) => ({ ...f, never: [...f.never.filter((o) => o !== origin), ...(on ? [origin] : [])] }));
  }

  // ── from Chrome ───────────────────────────────────────────────────────────

  /** What `source` has now, in place of what it had. When one was used here
   *  is this computer's own and stays. */
  bring(profile: string, source: string, logins: readonly Login[]): boolean {
    return this.write(profile, (f) => {
      const used = new Map((f.brought[source] ?? []).map((l) => [loginId(l), l.used]));
      return { ...f, brought: { ...f.brought, [source]: logins.map((l) => ({ ...l, used: Math.max(l.used, used.get(loginId(l)) ?? 0) })) } };
    });
  }
  broughtCount(profile: string, source: string): number {
    return this.read(profile)?.brought[source]?.length ?? 0;
  }
  unbring(profile: string, source: string): boolean {
    if (!this.read(profile)?.brought[source]) return true;
    return this.write(profile, (f) => {
      const { [source]: _out, ...brought } = f.brought;
      return { ...f, brought };
    });
  }

  /** The profile is gone, and everything of it. */
  forget(profile: string): void {
    this.held.delete(profile);
    rmSync(this.path(profile), { force: true });
  }
}

