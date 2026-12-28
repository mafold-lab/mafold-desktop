// Mafold's own browser profiles (cap `site-profiles`, ops 12-02 「通过profiles
// 来进行管理 … 这个pin我需要是long term的, 跟随profile」): the default one — the
// sites' own session, named after the account on the page — and any made
// here, each a session of its own. What each holds of the person's Chrome and
// Safari profiles (an import, kept in step: index.ts), and its pinned tabs.
// `site-profiles.json` in the app's data, and only that: the cookies live in
// each profile's session, and no key or value is ever written here.
//
// Before profiles, a Chrome or Safari profile brought in was a session of its
// own (`browser-profiles.json`, ProfileStore). Those were merged into the
// default profile (ops 12-02 "Merge into opsdu"): `migrate` in index.ts moves
// their logins over once, and this file then holds them as the default's.

import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { log } from "../log";
import { DEFAULT_PROFILE, MAX_PROFILE_PINS, type ProfilePin } from "../../shared/desktopHost.generated";
import type { Imported } from "./store";

/** A made profile's id: `p-` and 8 hex digits. */
export const MADE_PROFILE = /^p-[0-9a-f]{8}$/;

/** The longest name a profile may have. */
export const MAX_PROFILE_NAME = 40;

/** The most profiles made here (the default besides). */
export const MAX_PROFILES = 20;

export interface SavedProfile {
  id: string;
  /** "" for the default. */
  name: string;
  pins: ProfilePin[];
  /** The agent whose own it is (`mafold browser run --profile own`): it stays
   *  that agent's whatever the person renames it to. */
  agent?: string;
}

/** A browser profile brought into one of Mafold's. */
export interface SavedImport extends Imported {
  profile: string;
  source: string;
}

interface File {
  profiles: SavedProfile[];
  imports: SavedImport[];
  /** The old per-browser-profile sessions were merged into the default. */
  merged?: true;
}

/** One import's key: which profile, from which browser profile. */
export const importKey = (profile: string, source: string): string => `${profile}>${source}`;

/** A name as kept: trimmed, one line, not too long; null if nothing is left. */
export function profileName(raw: string): string | null {
  const name = raw.replace(/\s+/g, " ").trim().slice(0, MAX_PROFILE_NAME).trim();
  return name ? name : null;
}

const str = (v: unknown): v is string => typeof v === "string";

function readPins(v: unknown): ProfilePin[] {
  if (!Array.isArray(v)) return [];
  const out: ProfilePin[] = [];
  for (const p of v) {
    const o = p as Partial<ProfilePin> | null;
    if (o && str(o.url) && str(o.title)) out.push({ url: o.url, title: o.title });
  }
  return out.slice(0, MAX_PROFILE_PINS);
}

export class SiteProfileStore {
  private profiles: SavedProfile[] = [{ id: DEFAULT_PROFILE, name: "", pins: [] }];
  private imports: SavedImport[] = [];
  private mergedOld = false;

  constructor(
    private readonly file: string,
    private readonly makeId: () => string = () => `p-${randomBytes(4).toString("hex")}`,
  ) {
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<File> | null;
      if (!raw || typeof raw !== "object") return;
      const seen = new Set<string>();
      const profiles: SavedProfile[] = [];
      for (const p of Array.isArray(raw.profiles) ? raw.profiles : []) {
        const o = p as Partial<SavedProfile> | null;
        if (!o || !str(o.id) || seen.has(o.id) || (o.id !== DEFAULT_PROFILE && !MADE_PROFILE.test(o.id))) continue;
        const name = o.id === DEFAULT_PROFILE ? "" : profileName(str(o.name) ? o.name : "");
        if (name === null) continue;
        seen.add(o.id);
        profiles.push({ id: o.id, name, pins: readPins(o.pins), ...(o.id !== DEFAULT_PROFILE && str(o.agent) ? { agent: o.agent } : null) });
      }
      if (!seen.has(DEFAULT_PROFILE)) profiles.unshift({ id: DEFAULT_PROFILE, name: "", pins: [] });
      else profiles.sort((a, b) => (a.id === DEFAULT_PROFILE ? -1 : b.id === DEFAULT_PROFILE ? 1 : 0));
      this.profiles = profiles;
      for (const i of Array.isArray(raw.imports) ? raw.imports : []) {
        const o = i as Partial<SavedImport> | null;
        if (!o || !str(o.profile) || !str(o.source) || !seen.has(o.profile)) continue;
        if (typeof o.imported_at !== "number" || typeof o.imported_sites !== "number") continue;
        if (this.imports.some((x) => x.profile === o.profile && x.source === o.source)) continue;
        const sites = Array.isArray(o.sites) ? o.sites.filter(str) : undefined;
        this.imports.push({
          profile: o.profile,
          source: o.source,
          imported_at: o.imported_at,
          imported_sites: o.imported_sites,
          ...(sites ? { sites } : null),
          ...(typeof o.synced_at === "number" ? { synced_at: o.synced_at } : null),
          ...(o.passwords === true ? { passwords: true as const } : null),
        });
      }
      this.mergedOld = raw.merged === true;
    } catch {
      // None yet: only the default, holding nothing.
    }
  }

  list(): SavedProfile[] {
    return this.profiles.map((p) => ({ ...p, pins: [...p.pins] }));
  }

  has(id: string): boolean {
    return this.profiles.some((p) => p.id === id);
  }

  get(id: string): SavedProfile | undefined {
    const p = this.profiles.find((x) => x.id === id);
    return p && { ...p, pins: [...p.pins] };
  }

  /** The made ones' ids (each a session of its own). */
  made(): string[] {
    return this.profiles.filter((p) => p.id !== DEFAULT_PROFILE).map((p) => p.id);
  }

  /** The profile that is `agent`'s own. */
  ofAgent(agent: string): SavedProfile | undefined {
    const p = this.profiles.find((x) => x.agent === agent);
    return p && this.get(p.id);
  }

  create(raw: string, agent?: string): SavedProfile | null {
    const name = profileName(raw);
    if (name === null || this.made().length >= MAX_PROFILES) return null;
    let id = this.makeId();
    while (this.has(id)) id = this.makeId();
    const p: SavedProfile = { id, name, pins: [], ...(agent ? { agent } : null) };
    this.profiles.push(p);
    this.write();
    return { ...p, pins: [] };
  }

  rename(id: string, raw: string): boolean {
    const name = profileName(raw);
    const p = this.profiles.find((x) => x.id === id);
    if (!p || id === DEFAULT_PROFILE || name === null) return false;
    p.name = name;
    this.write();
    return true;
  }

  /** A made profile and its imports go; the default never does. */
  remove(id: string): boolean {
    if (id === DEFAULT_PROFILE || !this.has(id)) return false;
    this.profiles = this.profiles.filter((p) => p.id !== id);
    this.imports = this.imports.filter((i) => i.profile !== id);
    this.write();
    return true;
  }

  setPins(id: string, pins: readonly ProfilePin[]): boolean {
    const p = this.profiles.find((x) => x.id === id);
    if (!p) return false;
    p.pins = pins.slice(0, MAX_PROFILE_PINS).map((x) => ({ url: x.url, title: x.title }));
    this.write();
    return true;
  }

  imported(profile: string, source: string): SavedImport | undefined {
    const i = this.imports.find((x) => x.profile === profile && x.source === source);
    return i && { ...i };
  }

  importsOf(profile: string): SavedImport[] {
    return this.imports.filter((i) => i.profile === profile).map((i) => ({ ...i }));
  }

  allImports(): SavedImport[] {
    return this.imports.map((i) => ({ ...i }));
  }

  setImport(profile: string, source: string, v: Imported): void {
    if (!this.has(profile)) return;
    const next: SavedImport = { profile, source, ...v };
    const at = this.imports.findIndex((i) => i.profile === profile && i.source === source);
    if (at < 0) this.imports.push(next);
    else this.imports[at] = next;
    this.write();
  }

  deleteImport(profile: string, source: string): void {
    const before = this.imports.length;
    this.imports = this.imports.filter((i) => !(i.profile === profile && i.source === source));
    if (this.imports.length !== before) this.write();
  }

  get merged(): boolean {
    return this.mergedOld;
  }

  markMerged(): void {
    this.mergedOld = true;
    this.write();
  }

  private write(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const next = `${this.file}.next`;
      const out: File = { profiles: this.profiles, imports: this.imports, ...(this.mergedOld ? { merged: true as const } : null) };
      writeFileSync(next, JSON.stringify(out));
      renameSync(next, this.file);
    } catch (err) {
      log("site profiles not saved:", String(err));
    }
  }
}
