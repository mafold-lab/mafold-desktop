// Who turned the bots off on this computer, in the app's own data: linking it
// is what the app does by itself (cap `daemon-default`), and somebody who said
// no to that is not asked to say it again.

import { readFileSync, writeFileSync } from "node:fs";

import { log } from "../log";

export class KeptOff {
  private who: Set<string>;

  constructor(private readonly file: string) {
    this.who = new Set();
    try {
      const v: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (Array.isArray(v)) this.who = new Set(v.filter((x): x is string => typeof x === "string"));
    } catch {
      /* nobody yet */
    }
  }

  has(username: string): boolean {
    return this.who.has(username.toLowerCase());
  }

  set(username: string, off: boolean): void {
    const u = username.toLowerCase();
    if (this.who.has(u) === off) return;
    if (off) this.who.add(u);
    else this.who.delete(u);
    try {
      writeFileSync(this.file, JSON.stringify([...this.who]));
    } catch (err) {
      log("bots-off not kept:", String(err));
    }
  }
}
