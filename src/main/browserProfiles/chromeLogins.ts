// The passwords in a Chrome profile (cap `site-logins`; ops 12-22 «可以从Chrome
// 里搬嘛 以及password»), read from a copy as its cookies are (chrome.ts):
// `Login Data`, and `Login Data For Account` where Chrome keeps the ones it has
// only in the Google account. On macOS a password is sealed with the cookies'
// own key, without the host's hash in front.

import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

import { onCopy } from "./chrome";
import { decryptChromeValue } from "./cookies";
import { originOfLogin } from "../siteLogins/match";
import { loginId, type Login } from "../siteLogins/store";

/** Chrome counts microseconds from 1601. */
const EPOCH_MS = 11_644_473_600_000;
const ms = (v: unknown): number => Math.max(0, Number(v) - EPOCH_MS);

/** A profile's password databases, those there are. */
export const loginFiles = (profileDir: string): string[] => ["Login Data", "Login Data For Account"].map((f) => join(profileDir, f)).filter((f) => existsSync(f));

/** When they were last written. */
export const loginsWritten = (profileDir: string): number =>
  Math.max(0, ...loginFiles(profileDir).flatMap((f) => [f, `${f}-wal`, `${f}-journal`]).map((f) => statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? 0));

/** Every password of the web sites' own forms. One that doesn't decrypt is
 *  counted in `skipped`; an app's (`android://`), one behind a "Sign in with",
 *  and a site Chrome was told never to save aren't passwords to bring. */
export async function readChromeLogins(profileDir: string, key: Buffer): Promise<{ logins: Login[]; skipped: number }> {
  const by = new Map<string, Login>();
  let skipped = 0;
  for (const file of loginFiles(profileDir)) {
    await onCopy(file, (d) => {
      const q = d.prepare(
        "SELECT origin_url AS url, username_value AS user, password_value AS sealed, date_password_modified / 1000 AS modified, date_created / 1000 AS created, date_last_used / 1000 AS used FROM logins WHERE blacklisted_by_user = 0 AND scheme = 0",
      );
      for (const r of q.iterate() as IterableIterator<{ url: unknown; user: unknown; sealed: unknown; modified: unknown; created: unknown; used: unknown }>) {
        const origin = typeof r.url === "string" ? originOfLogin(r.url) : null;
        if (!origin || !(r.sealed instanceof Uint8Array) || !r.sealed.length) continue;
        const pass = decryptChromeValue(r.sealed, key, "", 0);
        if (pass === null) {
          skipped += 1;
          continue;
        }
        if (!pass) continue;
        const l: Login = { origin, user: typeof r.user === "string" ? r.user : "", pass, modified: Math.max(ms(r.modified), ms(r.created)), used: ms(r.used) };
        const had = by.get(loginId(l));
        if (!had || had.modified < l.modified) by.set(loginId(l), l);
      }
    });
  }
  return { logins: [...by.values()], skipped };
}
