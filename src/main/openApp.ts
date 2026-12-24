// "Open Telegram?" (cap `open-app`, ops 12-01 「mafold desk现在没有这个选项
// Open其他application」): a site on a tab sending the person to another program
// on this computer — a `tg:` link, Zoom's `zoommtg:`, `slack:` — is asked about,
// as Chrome asks, instead of refused without a word. The rule is policy.ts
// (`appLinkScheme`, `decideAppLink`); this is where it meets the tabs.
//
// The question is the page's to draw, in the window the site is in: the main
// window's page for its own tabs and for the Desk it draws (`desk: true`), the
// Desk's own page for its tabs. The page hears only who asks and which
// program; the link stays here and is opened from here, by the id the answer
// carries back from the page it was asked of. "Always allow" is one more of
// the site's answers (siteGrants.ts), so clearing site data forgets it, an
// incognito tab's lasts as long as its session, and a profile's is its own.

import { randomUUID } from "node:crypto";
import { app, type WebContents } from "electron";

import { log, redact } from "./log";
import { appLinkGrant, appLinkScheme, appName, decideAppLink, originOf } from "./policy";
import type { Shell } from "./shell";
import { siteGrantsOf } from "./sites";
import type { OpenAppAsk } from "../shared/desktopHost.generated";

/** How long a question waits for its answer: an answer later than that (a
 *  page that went, a question nobody saw) opens nothing. */
const ASK_MS = 5 * 60_000;

interface Asked {
  url: string;
  scheme: string;
  origin: string;
  site: WebContents;
  /** The page the question went to: only its answer counts. */
  to: WebContents;
  timer: NodeJS.Timeout;
}

/** The page that draws a site's question, and how to reach it. */
interface Asker {
  page: WebContents;
  /** The drawn Desk the site is a tab of, by its frame name: the main page asks. */
  frame: string | null;
  isSubscribed(name: "open-app"): boolean;
  emit(name: "open-app", payload: string): void;
}

export class OpenApps {
  private readonly asked = new Map<string, Asked>();

  constructor(private readonly shell: Shell) {}

  /** `site` sent the person to `url` (sites.ts, security.ts): open it, ask,
   *  or refuse it. `frame`: the document inside it that asked, when that isn't
   *  its own (an embedded frame): the one named, and answered for. `why` is for
   *  the log. */
  ask(site: WebContents, url: string, why: string, frame?: string): void {
    const scheme = appLinkScheme(url);
    if (!scheme || site.isDestroyed()) return log("refused app link:", why, redact(url));
    const origin = originOf(frame ?? site.getURL());
    const asker = this.askerOf(site);
    const grants = siteGrantsOf(site.session);
    const name = appName(app.getApplicationNameForProtocol(url));
    const decision = decideAppLink({
      site: origin,
      app: name,
      touched: this.shell.siteActs.recent(site, Date.now()) || this.shell.siteLoads.recent(site, Date.now()),
      always: !!origin && grants?.get(origin, appLinkGrant(scheme)) === true,
      asker: !!asker?.isSubscribed("open-app"),
    });
    if (decision === "open") {
      this.shell.openAppLink(url, why);
      return;
    }
    if (decision === "refuse" || !asker || !origin) {
      log("refused app link:", why, scheme, name ? "" : "(no program)");
      return;
    }
    // One question per tab at a time, as Chrome's: a site pressing on doesn't
    // stack them.
    for (const a of this.asked.values()) if (a.site === site) return log("app link already asked:", scheme);
    const id = randomUUID();
    const timer = setTimeout(() => this.asked.delete(id), ASK_MS);
    this.asked.set(id, { url, scheme, origin, site, to: asker.page, timer });
    site.once("destroyed", () => this.forget(id));
    const ask: OpenAppAsk = { id, app: name, origin, ...(asker.frame ? { desk: true as const, frame: asker.frame } : {}) };
    asker.emit("open-app", JSON.stringify(ask));
  }

  /** The person's answer, from the page `from` (bridge.ts). */
  answer(from: WebContents, id: string, open: boolean, always: boolean): void {
    const a = this.asked.get(id);
    if (!a || a.to !== from) return;
    this.forget(id);
    if (!open) return;
    if (always) siteGrantsOf(a.site.session)?.set(a.origin, appLinkGrant(a.scheme), true);
    this.shell.openAppLink(a.url, "open-app");
  }

  private forget(id: string): void {
    const a = this.asked.get(id);
    if (!a) return;
    clearTimeout(a.timer);
    this.asked.delete(id);
  }

  /** Whose tab the site is: the main page's, a Desk it draws (the main page
   *  asks, there, and is told which), or the Desk's own page. None for
   *  anything else. */
  private askerOf(site: WebContents): Asker | null {
    const host = site.getType() === "webview" ? site.hostWebContents : null;
    if (!host || host.isDestroyed()) return null;
    const shell = this.shell;
    const main = shell.page;
    const desk = shell.desk;
    const frame = desk?.frameOf(host) ?? null;
    if (main && !main.isDestroyed() && (host === main || frame)) {
      return { page: main, frame: host === main ? null : frame, isSubscribed: (n) => shell.isSubscribed(n), emit: (n, p) => shell.emit(n, p) };
    }
    if (desk?.owns(host)) return { page: host, frame: null, isSubscribed: (n) => desk.isSubscribed(n), emit: (n, p) => desk.emit(n, p) };
    return null;
  }
}
