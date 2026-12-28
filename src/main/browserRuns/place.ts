// A `mafold://` address in an agent's browser run (ops 12-27 「我希望mafold
// browser use可以用这些mafold://」). A file or an app opens in a tab of the
// run's own, on our site's page for that address, which draws that one thing
// and nothing around it (mafold-web lib/placeAlone.ts), signed in as the
// person. What has a public page goes to it, as any site. A chat, a channel or
// Settings doesn't open: the rule that an agent never uses Mafold as the
// person stands (siteSignIn.ts `showsLentMafold`).

import { isMafoldUrl, MAFOLD_SITE, mafoldUrl, mafoldWebUrl, openLinkOf, parseMafoldUrl } from "../../shared/mafoldUrl.generated";

/** Where an address takes a run: `place`, a page of ours drawn for it alone;
 *  `web`, a page like any other; or nowhere, and why. `url` is on `webOrigin`. */
export type PlaceWay = { way: "place"; address: string; url: string } | { way: "web"; url: string } | { way: "no"; why: string };

/** Null for what isn't an address of ours: a site's. */
export function placeWay(raw: string, webOrigin: string): PlaceWay | null {
  const address = isMafoldUrl(raw) ? raw.trim() : openLinkOf(raw, webOrigin);
  // The app itself: a tab sent there is taken as a site done with (AppPage.tsx
  // `back`), so the program would only hear its tab is gone.
  if (!address) return isApp(raw, webOrigin) ? { way: "no", why: OURS } : null;
  const place = parseMafoldUrl(address);
  if (!place) return { way: "no", why: `${address} isn't an address Mafold knows: mafold://file/<chat>/<message>/<n>, mafold://space/<group or @name>/<path>, or mafold://app/<owner>/<app>` };
  switch (place.kind) {
    case "file":
    case "space":
    case "app": {
      // The page is told by its whole address, so a place in the file
      // (`#page=3`) would make it another page: it opens at its start.
      const whole = "at" in place ? { ...place, at: undefined } : place;
      return { way: "place", address: mafoldUrl(whole), url: here(mafoldWebUrl(whole), webOrigin) };
    }
    case "share":
    case "doc":
    case "profile":
    case "post":
      return { way: "web", url: here(mafoldWebUrl(place), webOrigin) };
    case "place":
    case "channel":
      return { way: "no", why: "a chat doesn't open in an agent's tab: mafold read and mafold send are for chats" };
    default:
      return { way: "no", why: OURS };
  }
}

const OURS = "an agent's tab opens a Mafold file or app, not the person's own pages of Mafold";

function isApp(raw: string, webOrigin: string): boolean {
  try {
    const u = new URL(raw);
    return u.origin === webOrigin && /^\/app(\/|$)/.test(u.pathname);
  } catch {
    return false;
  }
}

const here = (url: string, webOrigin: string): string => url.replace(MAFOLD_SITE, `${webOrigin}/`);

/** An address as the program knows it: `mafold://…` for our `/open/…` pages. */
export const saidUrl = (url: string, webOrigin: string): string => openLinkOf(url, webOrigin) ?? url;

/** The page of a place says when it is up (`data-place` on its root): what
 *  the run is told when it can't be. */
export const PLACE_SAID: Readonly<Record<string, { code: "missing" | "refused" | "failed"; why: string }>> = {
  missing: { code: "missing", why: "not there, or not shared with the person" },
  unread: { code: "refused", why: "nothing in Mafold shows a file like this one" },
  "not-added": { code: "refused", why: "the person hasn't added this app: they open its address once and add it" },
  failed: { code: "failed", why: "it didn't load" },
};
