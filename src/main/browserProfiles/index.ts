// The person's Chrome and Safari logins, brought into Mafold's browser (cap
// `browser-profiles`; Settings ▸ Connections ▸ Browsers), and Mafold's
// own browser profiles they are brought into (cap `site-profiles`, ops 12-02;
// profiles.ts keeps them). The default profile is the sites' own session; one
// made here gets a session of its own (`profilePartition`), guarded as the
// sites' own is (sites.ts `guardProfile`). A browser profile can go into any
// of them, and a site tab there is signed in where it was. Bringing it in
// copies the cookies as they are then, on this computer only: nothing is sent
// anywhere, and the browsers' own files are only ever read, from a copy.
//
// After that a profile stays in step with its browser by itself (ops 11-18
// "Build it, always on"): its cookie file is watched, and what changed there
// comes over (sync.ts has the rule) a few seconds after the browser writes it,
// at launch, and every ten minutes besides. One way only: Mafold never writes
// to the browser. A sync never asks the person anything: Chrome's key is the
// one the Keychain gave on an import, kept sealed with the app's own
// safeStorage key (the one that already seals the sessions' cookies), so a
// restart doesn't ask the Keychain again; without safeStorage it is kept in
// memory only, and syncing a Chrome profile waits for the next import.
//
// On Windows no file of Chrome's gives its cookies to another app: they come
// through Mafold's extension in Chrome (extension/), which the person adds and
// presses Share in, and which hands them over again when they change. The rest,
// what is set, kept in step and taken out, is the same.
//
// What the page passes is checked in bridge.ts (validate.ts); this is the
// work. One import of a profile at a time, and a second one asked meanwhile
// says `busy` rather than racing it; an import waits for a sync under way.

import { mkdirSync, readFileSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { app, safeStorage, session as electronSession } from "electron";

import { log } from "../log";
import type { Os } from "../chrome";
import type { Shell } from "../shell";
import { hasProfileSession } from "../siteSessions";
import { forgetProfile, guardProfile } from "../sites";
import { urlHost } from "../siteHistoryFind";
import {
  DEFAULT_PROFILE,
  profilePartition,
  sessionOfProfile,
  type BrowserError,
  type BrowserImportResult,
  type BrowserKind,
  type BrowserPasswordsResult,
  type BrowserProfile,
  type BrowserSite,
  type BrowserSitesResult,
  type ProfilePin,
  type SiteProfileInfo,
} from "../../shared/desktopHost.generated";
import { ChromeExtension, type Scope } from "./extension";
import { chromeBase, chromeHosts, chromePassword, KeychainRefused, listChromeProfiles, readChromeCookies, type ChromeProfile } from "./chrome";
import { asBrowserCookie, chromeKey, cookieUrl, expired, groupSites, ofSites, registrableDomain, setDetails, type BrowserCookie } from "./cookies";
import { readChromeHistory, readChromeIcons } from "./chromeHistory";
import { loginsWritten, readChromeLogins } from "./chromeLogins";
import { listSafariProfiles, noAccess, readSafariCookies, type SafariProfile } from "./safari";
import { importKey, SiteProfileStore } from "./profiles";
import { ProfileStore, type Imported } from "./store";
import { copiesOf, CopyStore, heldPlace, mergeCopies, nextRun, planSync } from "./sync";

/** System Settings ▸ Privacy & Security ▸ Full Disk Access. */
export const FULL_DISK_ACCESS = "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles";

type Found = { browser: "chrome"; profile: ChromeProfile } | { browser: "safari"; profile: SafariProfile; blocked: boolean };

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

/** How long after launch the first sync runs: the window comes first. */
const FIRST_SYNC_MS = 10_000;
/** Every profile is synced this often too, in case a write wasn't seen. */
const SWEEP_MS = 10 * 60_000;

/** Chrome's history is read again this often, and only if it was written since:
 *  it can be a hundred megabytes to copy. */
const HISTORY_MS = 60 * 60_000;

/** This computer's name as the network knows it ("MacBook-Pro-4"), for the
 *  connection's label: macOS adds `.local`, which says nothing to a person. */
const machineName = (): string => hostname().replace(/\.local\.?$/i, "") || "Computer";

const sitesOf = async (ses: Electron.Session): Promise<BrowserSite[]> => groupSites((await ses.cookies.get({})).map((c) => ({ host: c.domain ?? "", cookies: 1 })));
const sitesHeld = async (ses: Electron.Session): Promise<number> => (await sitesOf(ses)).length;

export class BrowserProfiles {
  /** Before profiles: each browser profile brought in, a session of its own. */
  private readonly old: ProfileStore;
  readonly profiles: SiteProfileStore;
  private readonly copies: CopyStore;
  /** Chrome's key, sealed with safeStorage. */
  private readonly keyFile: string;
  // Everything below is by import (`importKey`): a browser profile brought
  // into one of Mafold's.
  private readonly importing = new Set<string>();
  /** Syncs under way: an import or a forget waits for its own. */
  private readonly syncing = new Map<string, Promise<void>>();
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly lastStart = new Map<string, number>();
  /** Each import's Chrome history: when it was read, and the file's own time then. */
  private readonly broughtAt = new Map<string, { at: number; mtime: number }>();
  private bringing: Promise<void> | null = null;
  /** Each import's passwords: the files' time when they were read. */
  private readonly passwordsAt = new Map<string, number>();
  private passing: Promise<void> | null = null;
  /** The merge of the old sessions into the default, once. */
  private readonly ready: Promise<void>;
  /** Chrome's cookie key, once the Keychain (or the sealed copy) gave it. A
   *  refusal isn't kept: the next import asks again. */
  private key: Promise<Buffer> | null = null;

  private readonly chromeBase: string;
  /** Where only Chrome can read its cookies (not the Mac): the way through it. */
  private readonly extension: ChromeExtension | null;

  constructor(
    private readonly shell: Shell,
    os: Os,
    private readonly home = homedir(),
  ) {
    const data = app.getPath("userData");
    const test = shell.cfg.test?.chrome;
    this.chromeBase = test?.base ?? chromeBase(home, os === "windows" ? process.env.LOCALAPPDATA || join(home, "AppData", "Local") : undefined);
    this.extension =
      os === "macos"
        ? null
        : new ChromeExtension({
            dir: join(data, "browser-import"),
            built: join(__dirname, "..", "native", `mafold-import-host${os === "windows" ? ".exe" : ""}`).replace("app.asar", "app.asar.unpacked"),
            chrome: { windows: os === "windows", base: this.chromeBase, ...(test ? { test: test.exe } : null) },
            scope: (source) => this.scopeOf(source),
            sync: (source, cookies) => this.handedOver(source, cookies),
          });
    app.on("before-quit", () => this.extension?.close());
    this.old = new ProfileStore(join(data, "browser-profiles.json"));
    this.profiles = new SiteProfileStore(join(data, "site-profiles.json"));
    this.copies = new CopyStore(join(data, "browser-profiles", "copies"));
    this.keyFile = join(data, "browser-profiles", "chrome-key");
    // Tabs come back with the page: every profile made before has its guards
    // before the page can ask for one.
    for (const id of this.profiles.made()) guardProfile(shell, id);
    this.ready = this.merge().catch((err: unknown) => log("browser profiles not merged:", String(err)));
    setTimeout(() => {
      void this.ready.then(() => {
        for (const i of this.profiles.allImports()) this.follow(i.profile, i.source);
        if (this.extension && this.profiles.allImports().some((i) => i.source.startsWith("chrome:"))) void this.extension.listen().catch((err: unknown) => log("chrome extension: no way in:", String(err)));
        setInterval(() => {
          for (const i of this.profiles.allImports()) if (!(this.extension && i.source.startsWith("chrome:"))) this.schedule(importKey(i.profile, i.source));
          this.bringHistories();
          this.syncPasswords();
        }, SWEEP_MS);
      });
    }, FIRST_SYNC_MS);
  }

  /** `partition` is a profile made here, and its session is guarded. */
  imported(partition: string): boolean {
    return hasProfileSession(partition) && this.profiles.made().some((id) => profilePartition(id) === partition);
  }

  /** A profile made here, its session guarded: what an agent's run may use
   *  (browserRuns/). */
  madeProfile(id: string): { name: string } | null {
    const p = this.profiles.get(id);
    return p && p.id !== DEFAULT_PROFILE && hasProfileSession(profilePartition(id)) ? { name: p.name } : null;
  }

  private session(profile: string): Electron.Session {
    return electronSession.fromPartition(sessionOfProfile(profile));
  }

  // ── the old sessions, merged into the default (ops 12-02 "Merge into opsdu") ──

  /** Each browser profile brought in before profiles had a session of its
   *  own. Its logins move into the default profile's, once: what the default
   *  already holds in the same place stays (a sign-in made here is the
   *  person's own), the rest comes over, and the import goes on as the
   *  default's, kept in step as before, with nothing asked of the Keychain. */
  private async merge(): Promise<void> {
    if (this.profiles.merged) return;
    const to = this.session(DEFAULT_PROFILE);
    for (const id of this.old.ids()) {
      const was = this.old.get(id);
      if (!was) continue;
      const from = electronSession.fromPartition(profilePartition(id));
      const here = new Set((await to.cookies.get({})).map(heldPlace));
      let set = 0;
      let kept = 0;
      for (const c of await from.cookies.get({})) {
        if (here.has(heldPlace(c))) {
          kept += 1;
          continue;
        }
        try {
          await to.cookies.set(setDetails(asBrowserCookie(c)));
          set += 1;
        } catch {
          // One Chromium won't take costs only itself, as on an import.
        }
      }
      await to.cookies.flushStore();
      const copies = this.copies.get(id);
      if (copies) this.copies.set(importKey(DEFAULT_PROFILE, id), copies);
      this.profiles.setImport(DEFAULT_PROFILE, id, { ...was, imported_sites: groupSites((await from.cookies.get({})).map((c) => ({ host: c.domain ?? "", cookies: 1 }))).length });
      await forgetProfile(id);
      this.copies.delete(id);
      this.old.delete(id);
      log(`browser profile ${id}: merged into the default profile, ${set} cookies in, ${kept} already there`);
    }
    this.profiles.markMerged();
  }

  // ── the browsers' profiles ───────────────────────────────────────────────

  /** Every Chrome and Safari profile on this computer, with what the default
   *  profile holds of it (`browsers.list`). */
  async list(): Promise<BrowserProfile[]> {
    await this.ready;
    const now = nowSeconds();
    const machine = machineName();
    const out: BrowserProfile[] = [];
    for (const p of listChromeProfiles(this.chromeBase)) {
      if (this.extension) {
        out.push(this.withImport({ id: `chrome:${p.dir}`, browser: "chrome", name: p.name, ...(p.email ? { email: p.email } : null), machine, sites: null, via: "extension" }));
        continue;
      }
      const sites = await chromeHosts(p.cookies, now).then(
        (hosts) => groupSites(hosts).length,
        (err: unknown) => {
          log("chrome profile not read:", p.dir, String(err));
          return null;
        },
      );
      out.push(this.withImport({ id: `chrome:${p.dir}`, browser: "chrome", name: p.name, ...(p.email ? { email: p.email } : null), machine, sites }));
    }
    const safari = await listSafariProfiles(this.home);
    for (const p of safari.profiles) {
      const sites = safari.blocked
        ? null
        : await readSafariCookies(p.cookies).then(
            (cookies) => groupSites(cookies.filter((c) => !expired(c, now)).map((c) => ({ host: c.host, cookies: 1 }))).length,
            (err: unknown) => {
              if (!noAccess(err)) log("safari profile not read:", p.key, String(err));
              return null;
            },
          );
      out.push(this.withImport({ id: `safari:${p.key}`, browser: "safari", name: p.name, machine, sites }));
    }
    return out;
  }

  private withImport(p: BrowserProfile): BrowserProfile {
    const i = this.profiles.imported(DEFAULT_PROFILE, p.id);
    return i ? { ...p, imported_at: i.imported_at, imported_sites: i.imported_sites, ...(i.synced_at ? { synced_at: i.synced_at } : null) } : p;
  }

  /** The sites a profile holds logins for, most cookies first. Chrome's host
   *  names aren't encrypted: this never asks the Keychain. */
  async sites(id: string): Promise<BrowserSitesResult> {
    try {
      const found = await this.find(id);
      if (!found) return { ok: false, error: "gone" };
      const now = nowSeconds();
      if (found.browser === "chrome" && this.extension) {
        // Its cookies' hosts can't be read either: where it has been, instead.
        const pages = await readChromeHistory(found.profile.history);
        return { ok: true, sites: groupSites(pages.map((p) => ({ host: urlHost(p.url).replace(/:\d+$/, ""), cookies: Math.max(1, p.visits) }))) };
      }
      if (found.browser === "chrome") return { ok: true, sites: groupSites(await chromeHosts(found.profile.cookies, now)) };
      if (found.blocked) return { ok: false, error: "full-disk-access" };
      const cookies = (await readSafariCookies(found.profile.cookies)).filter((c) => !expired(c, now));
      return { ok: true, sites: groupSites(cookies.map((c) => ({ host: c.host, cookies: 1 }))) };
    } catch (err) {
      return failure(err, "sites");
    }
  }

  // ── Mafold's profiles ────────────────────────────────────────────────────

  /** Every profile, the default first, with what each holds and its pins. */
  async profileList(): Promise<SiteProfileInfo[]> {
    await this.ready;
    const names = new Map<string, { browser: BrowserKind; name: string }>();
    for (const p of listChromeProfiles(this.chromeBase)) names.set(`chrome:${p.dir}`, { browser: "chrome", name: p.name });
    for (const p of (await listSafariProfiles(this.home)).profiles) names.set(`safari:${p.key}`, { browser: "safari", name: p.name });
    return this.profiles.list().map((p) => ({
      id: p.id,
      name: p.name,
      ...(p.agent ? { agent: p.agent } : null),
      pins: p.pins,
      imports: this.profiles.importsOf(p.id).map(({ profile: _p, source, passwords, ...i }) => {
        const seen = names.get(source);
        const browser: BrowserKind = seen?.browser ?? (source.startsWith("safari:") ? "safari" : "chrome");
        return { source, browser, name: seen?.name ?? source.slice(source.indexOf(":") + 1), ...(this.extension && browser === "chrome" ? { via: "extension" as const } : null), ...i, ...(passwords ? { passwords: this.shell.logins?.store.broughtCount(p.id, source) ?? 0 } : null) };
      }),
    }));
  }

  async create(name: string): Promise<SiteProfileInfo | null> {
    await this.ready;
    const p = this.profiles.create(name);
    if (!p) return null;
    // Guarded before any tab may show it.
    guardProfile(this.shell, p.id);
    log(`site profile ${p.id} made`);
    return { ...p, imports: [] };
  }

  /** The profile that is `agent`'s own, made the first time: its id, or null
   *  when there is no room for one (`MAX_PROFILES`). */
  async agentProfile(agent: string, name: string): Promise<string | null> {
    await this.ready;
    const had = this.profiles.ofAgent(agent);
    if (had) return had.id;
    const p = this.profiles.create(name, agent);
    if (!p) return null;
    guardProfile(this.shell, p.id);
    log(`site profile ${p.id} made, an agent's own`);
    return p.id;
  }

  /** `id` is an agent's own profile (siteSignIn.ts lends it nothing). */
  agentsOwn(id: string): boolean {
    return !!this.profiles.get(id)?.agent;
  }

  rename(id: string, name: string): boolean {
    return this.profiles.rename(id, name);
  }

  /** A profile made here, gone: what it brought in stops, and its session,
   *  its sites' permissions and its pins go with it. */
  async remove(id: string): Promise<boolean> {
    await this.ready;
    if (id === DEFAULT_PROFILE || !this.profiles.has(id)) return false;
    const imports = this.profiles.importsOf(id);
    if (imports.some((i) => this.importing.has(importKey(id, i.source)))) return false;
    for (const i of imports) {
      const k = importKey(id, i.source);
      this.unfollow(k);
      await this.syncing.get(k);
      this.copies.delete(k);
    }
    await forgetProfile(id);
    await this.shell.history?.clear(id);
    this.historyCleared(id);
    await this.passing;
    this.shell.logins?.store.forget(id);
    this.profiles.remove(id);
    this.dropKeyIfUnused();
    log(`site profile ${id} deleted`);
    return true;
  }

  setPins(id: string, pins: ProfilePin[]): boolean {
    return this.profiles.setPins(id, pins);
  }

  /** The sites a profile holds something of, most cookies first. */
  async profileSites(id: string): Promise<BrowserSite[]> {
    await this.ready;
    return this.profiles.has(id) ? sitesOf(this.session(id)) : [];
  }

  // ── bringing a browser profile in ────────────────────────────────────────

  /** `browsers.import`: into the default profile. */
  import(source: string, sites?: string[]): Promise<BrowserImportResult> {
    return this.importInto(DEFAULT_PROFILE, source, sites);
  }

  /** Bring a browser profile's logins into one of Mafold's: every site, or
   *  only `sites`. Again is a re-import: what came from it before and hasn't
   *  changed here since goes first, so a login signed out of in the browser
   *  is signed out here too, and what the profile holds of its own stays. */
  async importInto(profile: string, source: string, sites?: string[]): Promise<BrowserImportResult> {
    await this.ready;
    if (!this.profiles.has(profile)) return { ok: false, error: "failed", detail: "no such profile" };
    const k = importKey(profile, source);
    if (this.importing.has(k)) return { ok: false, error: "busy" };
    this.importing.add(k);
    try {
      await this.syncing.get(k);
      return await this.bringIn(profile, source, sites);
    } catch (err) {
      return failure(err, "import");
    } finally {
      this.importing.delete(k);
    }
  }

  private async bringIn(profile: string, source: string, only?: string[]): Promise<BrowserImportResult> {
    const found = await this.find(source);
    if (!found) return { ok: false, error: "gone" };
    const now = nowSeconds();
    const want = only ? new Set(only.map((s) => s.toLowerCase())) : undefined;

    let read: BrowserCookie[];
    let undecrypted = 0;
    if (found.browser === "chrome" && this.extension) {
      const shared = await this.extension.request(found.profile.dir, want ? [...want] : null);
      if (typeof shared === "string") return { ok: false, error: shared };
      try {
        const r = await this.takeIn(profile, source, shared.cookies, want, 0);
        shared.done(this.scopeOf(source));
        return r;
      } catch (err) {
        shared.done(null);
        throw err;
      }
    }
    if (found.browser === "chrome") {
      const kept = this.key !== null || this.sealedKey() !== null;
      ({ cookies: read, skipped: undecrypted } = await readChromeCookies(found.profile.cookies, await this.chromeKey(), now));
      if (kept && !read.length && undecrypted) {
        // Nothing opened with the kept key: Chrome's was made anew since.
        // Ask the Keychain for it once more.
        this.dropKey();
        ({ cookies: read, skipped: undecrypted } = await readChromeCookies(found.profile.cookies, await this.chromeKey(), now));
      }
    } else {
      if (found.blocked) return { ok: false, error: "full-disk-access" };
      read = await readSafariCookies(found.profile.cookies);
    }
    return this.takeIn(profile, source, read, want, undecrypted);
  }

  /** What was read of a browser profile, into one of Mafold's. */
  private async takeIn(profile: string, source: string, read: BrowserCookie[], want: ReadonlySet<string> | undefined, undecrypted: number): Promise<BrowserImportResult> {
    const k = importKey(profile, source);
    const cookies = ofSites(read.filter((c) => !expired(c, nowSeconds())), want);

    // Guarded before it holds anything, and before any tab may show it.
    if (profile !== DEFAULT_PROFILE) guardProfile(this.shell, profile);
    const ses = this.session(profile);
    // What came from it last time, of the sites asked for, and still as it
    // came: out first. The profile's own sign-ins, and other imports', stay.
    const last = this.copies.get(k) ?? {};
    const mine = want ? Object.fromEntries(Object.entries(last).filter(([site]) => want.has(site))) : last;
    for (const h of planSync([], await ses.cookies.get({}), mine).remove) {
      await ses.cookies.remove(cookieUrl(h.domain ?? "", h.path ?? "/", h.secure === true), h.name).catch(() => {});
    }

    // One cookie Chromium won't take (a name it finds invalid, a domain that
    // isn't the URL's) doesn't cost the rest: it is counted, and left.
    let set = 0;
    let refused = 0;
    const came = new Set<string>();
    for (const c of cookies) {
      try {
        await ses.cookies.set(setDetails(c));
        set += 1;
        came.add(registrableDomain(c.host));
      } catch {
        refused += 1;
      }
    }
    await ses.cookies.flushStore();

    const at = nowSeconds();
    // Some sites of a profile brought in whole leaves it whole; of one
    // brought in for some, adds to them.
    const before = this.profiles.imported(profile, source);
    const sites = !want ? undefined : before && !before.sites ? undefined : [...new Set([...(before?.sites ?? []), ...want])].sort();
    const copies = mergeCopies(last, copiesOf(cookies), want);
    this.profiles.setImport(profile, source, { imported_at: at, imported_sites: Object.keys(copies).length, ...(sites ? { sites } : null), synced_at: at, ...(before?.passwords ? { passwords: true as const } : null) });
    this.copies.set(k, copies);
    this.lastStart.set(k, Date.now());
    this.follow(profile, source, false);
    this.bringHistories();
    // Other sites picked: their passwords, not the last ones'.
    this.passwordsAt.delete(k);
    this.syncPasswords();
    log(`browser profile ${source} into ${profile}: ${set} cookies of ${came.size} sites in, ${refused} refused, ${undecrypted} not decrypted (${await sitesHeld(ses)} sites held)`);
    return { ok: true, sites: came.size, cookies: set, at };
  }

  // ── keeping in step ───────────────────────────────────────────────────────

  /** Watch a browser profile's cookie file for an import, and sync it now
   *  (`now`) or when it next changes. Its folder is watched rather than the
   *  file: Chrome and Safari replace the file, and a watch on it would end
   *  there. */
  private follow(profile: string, source: string, now = true): void {
    // The extension hands them over by itself.
    if (this.extension && source.startsWith("chrome:")) return;
    const k = importKey(profile, source);
    if (now) this.schedule(k);
    if (this.watchers.has(k)) return;
    void this.find(source).then(
      (found) => {
        if (!found || this.watchers.has(k) || !this.profiles.imported(profile, source)) return;
        if (found.browser === "safari" && found.blocked) return;
        const file = found.profile.cookies;
        const name = basename(file);
        try {
          const w = watch(dirname(file), (_event, changed) => {
            if (!changed || String(changed).startsWith(name)) this.schedule(k);
            if (String(changed ?? "").startsWith("Login Data")) this.passwordsSoon();
          });
          w.on("error", (err) => {
            log(`browser profile ${k}: watch ended:`, String(err));
            this.unfollow(k);
          });
          this.watchers.set(k, w);
        } catch (err) {
          log(`browser profile ${k}: not watched:`, String(err));
        }
      },
      (err: unknown) => log(`browser profile ${k}: not found to watch:`, String(err)),
    );
  }

  private unfollow(k: string): void {
    this.watchers.get(k)?.close();
    this.watchers.delete(k);
    const t = this.timers.get(k);
    if (t) clearTimeout(t);
    this.timers.delete(k);
  }

  /** A sync of import `k` soon: one waiting already covers this ask too. */
  private schedule(k: string): void {
    if (this.timers.has(k)) return;
    const wait = nextRun(Date.now(), this.lastStart.get(k)) - Date.now();
    this.timers.set(
      k,
      setTimeout(() => {
        this.timers.delete(k);
        if (this.importing.has(k) || this.syncing.has(k)) return this.schedule(k);
        const run = this.sync(k).finally(() => this.syncing.delete(k));
        this.syncing.set(k, run);
      }, wait),
    );
  }

  private async sync(k: string): Promise<void> {
    const at = k.indexOf(">");
    const [profile, source] = [k.slice(0, at), k.slice(at + 1)];
    const imported = this.profiles.imported(profile, source);
    if (!imported) return;
    this.lastStart.set(k, Date.now());
    try {
      const found = await this.find(source);
      if (!found) return;
      const now = nowSeconds();
      let read: BrowserCookie[];
      if (found.browser === "chrome") {
        const key = await this.keptKey();
        if (!key) return; // never asks: the next import will
        const r = await readChromeCookies(found.profile.cookies, key, now);
        if (!r.cookies.length && r.skipped) {
          log(`browser profile ${k}: the kept key opens nothing; syncing waits for the next import`);
          this.dropKey();
          return;
        }
        read = r.cookies;
      } else {
        if (found.blocked) return;
        read = await readSafariCookies(found.profile.cookies);
      }
      await this.apply(profile, source, imported, ofSites(read.filter((c) => !expired(c, now)), imported.sites ? new Set(imported.sites) : undefined));
    } catch (err) {
      log(`browser profile ${k}: sync failed:`, String(err));
    }
  }

  // ── handed over by the extension ─────────────────────────────────────────

  /** `browsers.cancel`. */
  cancelRequest(): void {
    this.extension?.cancel();
  }

  /** The sites of a Chrome profile any of Mafold's keeps in step. */
  private scopeOf(source: string): Scope {
    const imports = this.profiles.allImports().filter((i) => i.source === source);
    if (!imports.length) return null;
    return { sites: imports.some((i) => !i.sites) ? null : [...new Set(imports.flatMap((i) => i.sites ?? []))].sort() };
  }

  private async handedOver(source: string, cookies: BrowserCookie[]): Promise<void> {
    await this.ready;
    // Not one cookie in a whole Chrome is a reading that went wrong, not a
    // person signed out everywhere.
    if (!cookies.length) return;
    const now = nowSeconds();
    for (const i of this.profiles.allImports()) {
      const k = importKey(i.profile, i.source);
      if (i.source !== source || this.importing.has(k)) continue;
      await this.syncing.get(k);
      const run = this.apply(i.profile, source, i, ofSites(cookies.filter((c) => !expired(c, now)), i.sites ? new Set(i.sites) : undefined)).finally(() => this.syncing.delete(k));
      this.syncing.set(k, run);
      await run;
    }
  }

  private async apply(profile: string, source: string, imported: Imported, cookies: BrowserCookie[]): Promise<void> {
    const k = importKey(profile, source);
    const ses = this.session(profile);
    const plan = planSync(cookies, await ses.cookies.get({}), this.copies.get(k) ?? {});
    let set = 0;
    let refused = 0;
    for (const c of plan.set) {
      try {
        await ses.cookies.set(setDetails(c));
        set += 1;
      } catch {
        refused += 1;
      }
    }
    for (const h of plan.remove) {
      await ses.cookies.remove(cookieUrl(h.domain ?? "", h.path ?? "/", h.secure === true), h.name).catch(() => {});
    }
    let held = imported.imported_sites;
    if (plan.set.length || plan.remove.length) {
      await ses.cookies.flushStore();
      this.copies.set(k, plan.copies);
      held = Object.keys(plan.copies).length;
      log(`browser profile ${k}: synced, ${set} cookies in, ${refused} refused, ${plan.remove.length} out`);
    }
    // Taken out meanwhile: nothing to mark.
    const now = this.profiles.imported(profile, source);
    if (now) this.profiles.setImport(profile, source, { ...now, imported_sites: held, synced_at: nowSeconds() });
  }

  /** `browsers.forget`: out of the default profile. */
  forget(source: string): Promise<boolean> {
    return this.unimport(DEFAULT_PROFILE, source);
  }

  /** Stop keeping a browser profile in step in one of Mafold's, and take
   *  out the logins that came from it and are still as they came. Not while
   *  it is being brought in: that would bring it back. */
  async unimport(profile: string, source: string): Promise<boolean> {
    await this.ready;
    const k = importKey(profile, source);
    if (this.importing.has(k) || !this.profiles.imported(profile, source)) return false;
    this.unfollow(k);
    await this.syncing.get(k);
    const ses = this.session(profile);
    const out = planSync([], await ses.cookies.get({}), this.copies.get(k) ?? {}).remove;
    for (const h of out) await ses.cookies.remove(cookieUrl(h.domain ?? "", h.path ?? "/", h.secure === true), h.name).catch(() => {});
    await ses.cookies.flushStore();
    this.profiles.deleteImport(profile, source);
    this.copies.delete(k);
    this.broughtAt.delete(k);
    await this.shell.history?.unbring(profile, source);
    await this.passing;
    this.shell.logins?.store.unbring(profile, source);
    this.passwordsAt.delete(k);
    this.dropKeyIfUnused();
    log(`browser profile ${source} out of ${profile}: ${out.length} cookies out`);
    return true;
  }

  // ── where Chrome has been (siteHistory.ts) ───────────────────────────────

  /** Bring in what Chrome remembers of every Chrome profile brought in, where
   *  it was written since the last time, once an hour at most. Only while the
   *  page has the history on. A history that can't be read costs the
   *  suggestions, never the logins. */
  bringHistories(): void {
    if (this.bringing || !this.shell.history?.keeping) return;
    this.bringing = (async () => {
      await this.ready;
      const chrome = new Map(listChromeProfiles(this.chromeBase).map((p) => [`chrome:${p.dir}`, p]));
      for (const i of this.profiles.allImports()) {
        const from = chrome.get(i.source);
        if (from) await this.bringHistory(i.profile, i.source, from, i.sites);
      }
    })()
      .catch((err: unknown) => log("chrome history not brought:", String(err)))
      .finally(() => (this.bringing = null));
  }

  private async bringHistory(profile: string, source: string, from: ChromeProfile, only?: string[]): Promise<void> {
    const history = this.shell.history;
    const k = importKey(profile, source);
    try {
      const mtime = Math.max(...[from.history, `${from.history}-wal`, `${from.history}-journal`].map((f) => statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? 0));
      const had = this.broughtAt.get(k);
      if (!history || !mtime || (had && (had.mtime === mtime || Date.now() - had.at < HISTORY_MS))) return;
      const want = only && new Set(only);
      const pages = await readChromeHistory(from.history, want && ((host) => want.has(registrableDomain(host))));
      const icons = await readChromeIcons(from.icons, new Set(pages.map((p) => urlHost(p.url)))).catch((err: unknown) => {
        log(`browser profile ${k}: icons not read:`, String(err));
        return new Map<string, string>();
      });
      // Taken out meanwhile: it stays out.
      if (!this.profiles.imported(profile, source)) return;
      await history.bring(profile, source, pages, icons);
      this.broughtAt.set(k, { at: Date.now(), mtime });
      log(`browser profile ${k}: ${pages.length} pages of history in, ${icons.size} icons`);
    } catch (err) {
      log(`browser profile ${k}: history not read:`, String(err));
    }
  }

  /** `profile`'s history was cleared: Chrome's comes in again next time. */
  historyCleared(profile: string): void {
    for (const k of [...this.broughtAt.keys()]) if (k.startsWith(`${profile}>`)) this.broughtAt.delete(k);
  }

  // ── Chrome's passwords (siteLogins/) ─────────────────────────────────────

  /** `profiles.passwords`: a Chrome import's passwords in, and kept in step
   *  from then on; or out. The key is the cookies', so an import already made
   *  has it and the Keychain isn't asked again. */
  async passwords(profile: string, source: string, on: boolean): Promise<BrowserPasswordsResult> {
    await this.ready;
    const k = importKey(profile, source);
    const store = this.shell.logins?.store;
    if (!store || !source.startsWith("chrome:") || !this.profiles.imported(profile, source)) return { ok: false, error: "failed" };
    await this.passing;
    try {
      if (on) {
        const found = await this.find(source);
        if (found?.browser !== "chrome") return { ok: false, error: "gone" };
        const held = this.key !== null || this.sealedKey() !== null;
        if (!(await this.bringPasswords(profile, source, found.profile, await this.chromeKey()))) {
          // The kept key opens none of them: Chrome's was made anew since.
          if (!held) return { ok: false, error: "failed" };
          this.dropKey();
          if (!(await this.bringPasswords(profile, source, found.profile, await this.chromeKey()))) return { ok: false, error: "failed" };
        }
      } else {
        if (!store.unbring(profile, source)) return { ok: false, error: "failed" };
        this.passwordsAt.delete(k);
      }
      const { passwords: _was, ...now } = this.profiles.imported(profile, source)!;
      this.profiles.setImport(profile, source, { ...now, ...(on ? { passwords: true as const } : null) });
      return { ok: true, count: store.broughtCount(profile, source) };
    } catch (err) {
      const f = failure(err, "passwords");
      return { ok: false, error: f.error };
    }
  }

  /** False when `key` opens none of them, or they couldn't be kept. */
  private async bringPasswords(profile: string, source: string, from: ChromeProfile, key: Buffer): Promise<boolean> {
    const at = loginsWritten(dirname(from.history));
    const { logins, skipped } = await readChromeLogins(dirname(from.history), key);
    if (!logins.length && skipped) return false;
    const i = this.profiles.imported(profile, source);
    if (!i) return false;
    const want = i.sites && new Set(i.sites);
    const mine = want ? logins.filter((l) => want.has(registrableDomain(new URL(l.origin).hostname))) : logins;
    if (!this.shell.logins?.store.bring(profile, source, mine)) return false;
    this.passwordsAt.set(importKey(profile, source), at);
    log(`browser profile ${importKey(profile, source)}: ${mine.length} passwords in, ${skipped} not decrypted`);
    return true;
  }

  private soon: ReturnType<typeof setTimeout> | null = null;
  /** Chrome wrote its passwords: once it has settled. */
  private passwordsSoon(): void {
    this.soon ??= setTimeout(() => {
      this.soon = null;
      this.syncPasswords();
    }, 3_000);
  }

  /** Every import whose passwords come in, where Chrome wrote them since.
   *  Only with the key already kept: this never asks the person anything. */
  syncPasswords(): void {
    if (this.passing || !this.shell.logins?.keeping) return;
    this.passing = (async () => {
      await this.ready;
      const chrome = new Map(listChromeProfiles(this.chromeBase).map((p) => [`chrome:${p.dir}`, p]));
      for (const i of this.profiles.allImports()) {
        const from = i.passwords && chrome.get(i.source);
        if (!from || this.passwordsAt.get(importKey(i.profile, i.source)) === loginsWritten(dirname(from.history))) continue;
        const key = await this.keptKey();
        if (!key) return;
        await this.bringPasswords(i.profile, i.source, from, key);
      }
    })()
      .catch((err: unknown) => log("chrome passwords not brought:", err instanceof Error ? err.name : "error"))
      .finally(() => (this.passing = null));
  }

  openFullDiskAccess(): void {
    this.shell.openSystemSettings(FULL_DISK_ACCESS);
  }

  /** No Chrome profile left to keep in step: its key isn't kept either. */
  private dropKeyIfUnused(): void {
    if (this.profiles.allImports().some((i) => i.source.startsWith("chrome:"))) return;
    this.dropKey();
    void this.extension?.stop().catch((err: unknown) => log("chrome extension: not taken out:", String(err)));
  }

  /** Chrome's key for an import: kept, or asked of the Keychain (and kept). */
  private chromeKey(): Promise<Buffer> {
    const k = (this.key ??= Promise.resolve(this.sealedKey()).then(
      (sealed) =>
        sealed ??
        chromePassword()
          .then(chromeKey)
          .then((key) => {
            this.seal(key);
            return key;
          }),
    ));
    k.catch(() => {
      if (this.key === k) this.key = null;
    });
    return k;
  }

  /** Chrome's key for a sync: only one already kept, never the Keychain. */
  private async keptKey(): Promise<Buffer | null> {
    if (this.key) return this.key.catch(() => null);
    const sealed = this.sealedKey();
    if (sealed) this.key = Promise.resolve(sealed);
    return sealed;
  }

  private sealedKey(): Buffer | null {
    try {
      if (!safeStorage.isEncryptionAvailable()) return null;
      const key = Buffer.from(safeStorage.decryptString(readFileSync(this.keyFile)), "base64");
      return key.length === 16 ? key : null;
    } catch {
      return null;
    }
  }

  private seal(key: Buffer): void {
    try {
      if (!safeStorage.isEncryptionAvailable()) return;
      mkdirSync(dirname(this.keyFile), { recursive: true });
      writeFileSync(this.keyFile, safeStorage.encryptString(key.toString("base64")), { mode: 0o600 });
    } catch (err) {
      log("chrome key not kept:", String(err));
    }
  }

  private dropKey(): void {
    this.key = null;
    rmSync(this.keyFile, { force: true });
  }

  private async find(id: string): Promise<Found | null> {
    const [browser, rest] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
    if (browser === "chrome") {
      const profile = listChromeProfiles(this.chromeBase).find((p) => p.dir === rest);
      return profile ? { browser, profile } : null;
    }
    if (browser === "safari") {
      const { profiles, blocked } = await listSafariProfiles(this.home);
      const profile = profiles.find((p) => p.key === rest);
      return profile ? { browser, profile, blocked } : null;
    }
    return null;
  }
}

/** An error as the page gets it. Never a cookie, never the key: `detail` is
 *  the error's own words, for the log the page may show. */
function failure(err: unknown, what: string): { ok: false; error: BrowserError; detail?: string } {
  if (err instanceof KeychainRefused) {
    log(`browser profiles ${what}: keychain said no (${err.message})`);
    return { ok: false, error: "keychain" };
  }
  if (noAccess(err)) return { ok: false, error: "full-disk-access" };
  log(`browser profiles ${what} failed:`, String(err));
  return { ok: false, error: "failed", detail: err instanceof Error ? err.message : String(err) };
}
