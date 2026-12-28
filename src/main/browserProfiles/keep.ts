// A profile lasts (ops 12-21 「profile应该要长久存续」). Many sites sign a person
// in with a cookie that has no date, which Chromium drops when the app quits:
// after a restart the profile was there and signed out. Chrome keeps those
// when it is set to continue where it left off; here every session on disk
// (the default profile's, and each one made here) does. Incognito never: it
// is held in memory (sites.ts).
//
// A site that signs the person out deletes its cookie, dated or not, so a
// sign-out stays one. Only a cookie still standing once the site has settled
// is given a date, so one set and taken back at once never comes back.

import type { Cookie, CookiesSetDetails, Session } from "electron";

import { log } from "../log";
import { asBrowserCookie, setDetails } from "./cookies";

/** The longest Chromium keeps any cookie. */
export const KEEP_SECONDS = 400 * 86_400;

/** How long after a site sets one it is given its date. */
export const KEEP_SETTLE_MS = 2_000;

/** What to set so that the cookies with no date outlive a restart. */
export const datedCookies = (held: readonly Cookie[], now: number): CookiesSetDetails[] =>
  held.filter((c) => c.session).map((c) => setDetails({ ...asBrowserCookie(c), expires: now + KEEP_SECONDS }));

/** Keep what sites sign the person in with in `ses` over a restart. */
export function keepLogins(ses: Session): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const date = async () => {
    timer = null;
    let any = false;
    for (const d of datedCookies(await ses.cookies.get({ session: true }), Math.floor(Date.now() / 1000))) {
      // One Chromium won't take costs only itself, as on an import.
      await ses.cookies.set(d).then(() => (any = true), () => {});
    }
    if (any) await ses.cookies.flushStore();
  };
  ses.cookies.on("changed", (_e, cookie, _cause, removed) => {
    if (removed || !cookie.session) return;
    timer ??= setTimeout(() => void date().catch((err: unknown) => log("logins not kept:", String(err))), KEEP_SETTLE_MS);
  });
}
