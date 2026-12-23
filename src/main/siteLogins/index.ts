// The passwords Mafold's browser keeps, at work in a tab (cap `site-logins`).
// The sites' own preload (preload/loginForms.ts) says when the person pressed a
// sign-in field, and what they signed in with; the page (mafold-web
// components/SiteLogins.tsx) draws the list and the question, and hears names
// only. The password goes from the store into the form it is for, checked again
// as it goes: the tab still on that site, and no agent's run holding it.
//
// One is offered to be kept once the site has taken it: the form gone, asked
// twice (`ASK_MS` apart), within `TAKEN_MS`. A wrong password leaves the form
// where it is, and nothing is asked.
//
// Off until the page says otherwise (`logins.keep`).

import { randomUUID } from "node:crypto";
import { clipboard, dialog, ipcMain, systemPreferences, type IpcMainEvent, type WebContents } from "electron";

import { log } from "../log";
import type { Shell } from "../shell";
import { pageSite } from "../sites";
import { siteSessionOf } from "../siteSessions";
import { registrableDomain } from "../browserProfiles/cookies";
import { matches, originOfLogin, siteName } from "./match";
import type { KeptLogin, LoginStore } from "./store";
import { DEFAULT_PROFILE, IPC, SITE_INCOGNITO_PARTITION, type SiteLogin, type SiteLoginEvent } from "../../shared/desktopHost.generated";

export const ASK_MS = 700;
export const TAKEN_MS = 30_000;
/** A name typed on a page of its own goes with the password on the next. */
const NAME_MS = 10 * 60_000;
/** A question nobody answered. */
const SAVE_MS = 5 * 60_000;
/** A copied password leaves the clipboard. */
const COPIED_MS = 60_000;
const MAX = 1000;

interface Asked {
  profile: string;
  origin: string;
  user: string;
  pass: string;
}
interface Tab {
  offer?: { id: string; profile: string };
  name?: { user: string; site: string; at: number };
  /** Signed in with, and not yet known to be right. */
  pending?: Asked & { at: number; gone: number };
  timer?: ReturnType<typeof setInterval>;
}

const told = (l: KeptLogin): SiteLogin => ({ id: l.id, site: siteName(l.origin), user: l.user, from: l.from });
const word = (v: unknown): string | null => (typeof v === "string" && v.length <= MAX ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 100_000 ? v : null);

export class SiteLogins {
  private on = false;
  private readonly tabs = new Map<WebContents, Tab>();
  private readonly asks = new Map<string, Asked & { tab: WebContents }>();

  constructor(
    private readonly shell: Shell,
    readonly store: LoginStore,
  ) {
    ipcMain.on(IPC.siteLogin, (e, m) => {
      try {
        this.heard(e, m as Record<string, unknown>);
      } catch (err) {
        log("site login failed:", err instanceof Error ? err.name : "error");
      }
    });
  }

  get keeping(): boolean {
    return this.on;
  }
  keep(on: boolean): void {
    this.on = on;
  }

  private emit(e: SiteLoginEvent): void {
    this.shell.emit("site-login", JSON.stringify(e));
  }

  /** The profile whose logins `c` may use now, or null: not one of the page's
   *  tabs, incognito, an agent's own, or in an agent's hands. */
  private profileOf(c: WebContents): string | null {
    if (!this.on || c.isDestroyed() || !pageSite(this.shell, c.id) || this.shell.browserRuns?.holds(c)) return null;
    const at = siteSessionOf(c.session);
    if (!at || at.partition === SITE_INCOGNITO_PARTITION) return null;
    const profile = at.profile ?? DEFAULT_PROFILE;
    return this.shell.browserProfiles?.agentsOwn(profile) ? null : profile;
  }

  private tab(c: WebContents): Tab {
    const had = this.tabs.get(c);
    if (had) return had;
    const t: Tab = {};
    this.tabs.set(c, t);
    c.on("did-start-navigation", (e) => {
      if (e.isMainFrame && !e.isSameDocument) this.away(c);
    });
    c.once("destroyed", () => {
      if (t.timer) clearInterval(t.timer);
      this.tabs.delete(c);
      for (const [id, a] of this.asks) if (a.tab === c) this.asks.delete(id);
    });
    return t;
  }

  private away(c: WebContents): void {
    const t = this.tabs.get(c);
    if (!t?.offer) return;
    t.offer = undefined;
    this.emit({ kind: "away", tab: c.id });
  }

  private heard(e: IpcMainEvent, m: Record<string, unknown> | null): void {
    const c = e.sender;
    const frame = e.senderFrame;
    if (!m || !frame || c.getType() !== "webview") return;
    // The tab's own document, by process + routing id as bridge.ts does.
    if (frame.processId !== c.mainFrame.processId || frame.routingId !== c.mainFrame.routingId) return;
    const profile = this.profileOf(c);
    const origin = originOfLogin(frame.url);
    if (!profile || !origin) return;
    const t = this.tab(c);
    if (m.t === "field") return this.offer(c, t, profile, frame.url, m.box as Record<string, unknown> | null);
    if (m.t === "away") return this.away(c);
    const user = word(m.user);
    const site = registrableDomain(new URL(origin).hostname);
    if (m.t === "user" && user) t.name = { user, site, at: Date.now() };
    if (m.t === "submit") {
      const pass = word(m.pass);
      if (!pass || user === null) return;
      const name = t.name && t.name.site === site && Date.now() - t.name.at < NAME_MS ? t.name.user : "";
      this.signedIn(c, t, { profile, origin, user: user || name, pass });
    }
    if (m.t === "state" && t.pending) {
      t.pending.gone = m.form === true ? 0 : t.pending.gone + 1;
      if (t.pending.gone >= 2) this.taken(c, t);
    }
  }

  // ── offered, and put in ───────────────────────────────────────────────────

  private offer(c: WebContents, t: Tab, profile: string, url: string, box: Record<string, unknown> | null): void {
    const [x, y, width, height] = [num(box?.x), num(box?.y), num(box?.width), num(box?.height)];
    if (x === null || y === null || width === null || height === null) return;
    const logins = this.store.forPage(profile, url);
    if (!logins.length) return;
    const z = c.getZoomFactor();
    t.offer = { id: randomUUID(), profile };
    this.emit({ kind: "offer", id: t.offer.id, tab: c.id, box: { x: x * z, y: y * z, width: width * z, height: height * z }, logins: logins.map(told) });
  }

  fill(offer: string, login: string): boolean {
    const found = [...this.tabs].find(([, t]) => t.offer?.id === offer);
    if (!found) return false;
    const [c, t] = found;
    const profile = this.profileOf(c);
    t.offer = undefined;
    if (!profile) return false;
    const l = this.store.forPage(profile, c.mainFrame.url).find((x) => x.id === login);
    if (!l) return false;
    c.mainFrame.send(IPC.siteLoginFill, { origin: new URL(c.mainFrame.url).origin, user: l.user, pass: l.pass });
    this.store.used(profile, l.id);
    return true;
  }

  // ── signed in with, and asked about ───────────────────────────────────────

  /** What is kept already for this: the same name, or no name was seen and
   *  the password is one of the site's. */
  private kept(a: Asked): KeptLogin | undefined {
    const here = this.store.forPage(a.profile, a.origin);
    return here.find((l) => l.user === a.user) ?? (a.user ? undefined : here.find((l) => l.pass === a.pass));
  }

  private signedIn(c: WebContents, t: Tab, a: Asked): void {
    this.stop(t);
    if (this.store.never(a.profile).some((o) => matches(o, a.origin)) || this.kept(a)?.pass === a.pass) return;
    t.pending = { ...a, at: Date.now(), gone: 0 };
    t.timer = setInterval(() => {
      if (!t.pending || c.isDestroyed() || Date.now() - t.pending.at > TAKEN_MS || this.profileOf(c) !== a.profile) return this.stop(t);
      if (!c.isLoadingMainFrame()) c.mainFrame.send(IPC.siteLoginAsk);
    }, ASK_MS);
  }

  private stop(t: Tab): void {
    if (t.timer) clearInterval(t.timer);
    t.timer = undefined;
    t.pending = undefined;
  }

  private taken(c: WebContents, t: Tab): void {
    const p = t.pending;
    this.stop(t);
    if (!p) return;
    const id = randomUUID();
    // The last question of a tab is the one that counts.
    for (const [had, a] of this.asks) if (a.tab === c) this.asks.delete(had);
    this.asks.set(id, { profile: p.profile, origin: p.origin, user: p.user, pass: p.pass, tab: c });
    setTimeout(() => this.asks.delete(id), SAVE_MS).unref?.();
    this.emit({ kind: "save", id, tab: c.id, site: siteName(p.origin), user: p.user, update: !!this.kept(p) });
  }

  save(ask: string, answer: "save" | "no" | "never"): boolean {
    const a = this.asks.get(ask);
    if (!a) return false;
    this.asks.delete(ask);
    if (answer === "no") return true;
    if (answer === "never") return this.store.setNever(a.profile, a.origin, true);
    // A new password for one kept goes in its place, under the host it has.
    return this.store.save(a.profile, this.kept(a)?.origin ?? a.origin, a.user, a.pass);
  }

  // ── the list (Settings ▸ Connections ▸ Browsers) ──────────────────────────

  list(profile: string): { logins: SiteLogin[]; never: string[] } {
    const logins = this.store.all(profile).map(told).sort((a, b) => a.site.localeCompare(b.site) || a.user.localeCompare(b.user));
    return { logins, never: this.store.never(profile).map(siteName) };
  }

  allow(profile: string, site: string): boolean {
    const origin = this.store.never(profile).find((o) => siteName(o) === site);
    return !!origin && this.store.setNever(profile, origin, false);
  }

  /** In the shell's own dialog, never the page's: a card runs in the page. */
  async show(profile: string, id: string): Promise<boolean> {
    const l = this.store.get(profile, id);
    if (!l) return false;
    const f = (k: string, vars?: Record<string, string>) => this.shell.strings.frozen(k, vars);
    const site = siteName(l.origin);
    try {
      await systemPreferences.promptTouchID(f("desktop.logins.touchId", { site }));
    } catch {
      return false;
    }
    const options = { type: "none" as const, message: site, detail: `${l.user}\n${l.pass}`, buttons: [f("desktop.logins.done"), f("desktop.logins.copy")], defaultId: 0, cancelId: 0 };
    const win = this.shell.window;
    const r = await (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
    if (r.response === 1) {
      clipboard.writeText(l.pass);
      setTimeout(() => {
        // Whatever was copied since is theirs.
        void Promise.resolve(clipboard.readText()).then((now) => now === l.pass && clipboard.clear());
      }, COPIED_MS).unref?.();
    }
    return true;
  }
}
