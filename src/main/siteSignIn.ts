// Sign in with Mafold in Mafold's browser (cap `site-signin`, flag
// `browserSignIn`, client-shared/browserSignIn.ts). The page says which of its
// accounts the sites' tabs are lent (`setSiteSignIn`); the sites' own preload
// (src/preload/site.ts) asks here at the top of each document and is answered
// only for a mafold.com main frame in a session that lends: the sites' own
// session and each imported profile's not left out. Incognito never.
//
// What the page said is held in memory only: until it has said anything this
// launch, tabs are left exactly as they are (a tab opened before the page is
// up keeps what it had), and its `lend: null` takes back what was lent.

import { ipcMain, type IpcMainEvent, type Session, type WebContents } from "electron";
import { join } from "node:path";

import { log } from "./log";
import { originOf } from "./policy";
import type { Shell } from "./shell";
import { siteSessionOf } from "./siteSessions";
import { DEFAULT_PROFILE, IPC, type PlaceSession, SITE_INCOGNITO_PARTITION, SITE_PARTITION, type SiteSignIn } from "../shared/desktopHost.generated";

const PRELOAD_ID = "mafold-site-signin";

let said: SiteSignIn | undefined;
/** Whether a profile is an agent's own (`mafold browser run --profile own`):
 *  nothing is lent there, or it would be the person in it. */
let agentsOwn: (profile: string) => boolean = () => false;

/** Put the sites' preload on a site session (sites.ts, before it shows
 *  anything). Not incognito: nothing is lent there, so nothing need ask. */
export function lendToSession(ses: Session, partition: string): void {
  if (partition === SITE_INCOGNITO_PARTITION) return;
  if (ses.getPreloadScripts().some((p) => p.id === PRELOAD_ID)) return;
  ses.registerPreloadScript({ id: PRELOAD_ID, type: "frame", filePath: join(__dirname, "..", "preload", "site.js") });
}

/** The page's word (bridge.ts checked who said it and its shape). */
export function setSiteSignIn(s: SiteSignIn): void {
  said = s;
}

/** What a site session's tabs are lent now: `undefined` while the page has
 *  said nothing, null for nothing. */
export function lentTo(ses: Session): SiteSignIn["lend"] | undefined {
  if (said === undefined) return undefined;
  const where = siteSessionOf(ses);
  if (!where || where.partition === SITE_INCOGNITO_PARTITION) return null;
  // The sites' own session is the default profile (`site-profiles`): left out
  // by its id like any other.
  const profile = where.profile ?? (where.partition === SITE_PARTITION ? DEFAULT_PROFILE : undefined);
  if (profile && (said.skipProfiles.includes(profile) || agentsOwn(profile))) return null;
  return said.lend;
}

/** Is this site tab showing a mafold.com page signed in with what was lent?
 *  A browser run stops there (browserRuns/pageApi.ts): it would be the person.
 *  Not the one page that draws a `mafold://` file or app for the run
 *  (browserRuns/tabs.ts `placed`): there is nothing else of theirs in it. */
export function showsLentMafold(shell: Shell, contents: WebContents): boolean {
  if (!lentTo(contents.session)) return false;
  const placed = !!shell.browserRuns?.placed(contents);
  return contents.mainFrame.framesInSubtree.some((f) => originOf(f.url) === shell.cfg.webOrigin && !(placed && !f.parent));
}

/** The preload's question, answered for a mafold.com main frame of a site
 *  tab, and nothing else. */
function answer(shell: Shell, e: IpcMainEvent): { lend?: SiteSignIn["lend"]; place?: PlaceSession } | null {
  const frame = e.senderFrame;
  const c = e.sender;
  if (!frame || c.getType() !== "webview") return null;
  // The frame by process + routing id, as bridge.ts does: not object identity.
  const main = c.mainFrame;
  if (frame.processId !== main.processId || frame.routingId !== main.routingId) return null;
  if (originOf(frame.url) !== shell.cfg.webOrigin) return null;
  const lend = lentTo(c.session);
  const place = shell.browserRuns?.placeFor(c, frame.url);
  return lend === undefined && !place ? null : { ...(lend === undefined ? {} : { lend }), ...(place ? { place } : {}) };
}

export function registerSiteSignIn(shell: Shell): void {
  agentsOwn = (id) => !!shell.browserProfiles?.agentsOwn(id);
  ipcMain.on(IPC.siteSignInTake, (e) => {
    try {
      e.returnValue = answer(shell, e);
    } catch (err) {
      log("site sign-in failed:", String(err));
      e.returnValue = null;
    }
  });
}
