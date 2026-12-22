// What Chrome needs on this computer to reach the app, and opening Chrome: the
// host program and its manifest in a folder of the app's data, a key in the
// person's registry that names it (Chrome looks nowhere else on Windows), and
// Chrome started in one of its profiles. Chrome's own files are only read.

import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { log } from "../../log";

export const HOST_NAME = "com.mafold.import";

/** The extension, by the id its `key` gives it (browser-ext/manifest.json). */
export const EXTENSION_ID = "jmlkhlnnbigbmbdmpkcabeamfibbagpn";
/** The id the Chrome Web Store gave it, once it has one: that one is where a
 *  person gets it from. */
export const STORE_ID: string | null = null;
export const EXTENSION_IDS: readonly string[] = [...(STORE_ID ? [STORE_ID] : []), EXTENSION_ID];
export const storeUrl = (id: string): string => `https://chromewebstore.google.com/detail/${id}`;

const GOOGLE = "Software\\Google\\Chrome\\NativeMessagingHosts";
const CHROMIUM = "Software\\Chromium\\NativeMessagingHosts";

export interface ChromePlace {
  windows: boolean;
  /** Chrome's folder of profiles. */
  base: string;
  /** e2e only: the browser to start on `base`, a Chromium. */
  test?: string;
}

/** Where Chrome's program is on Windows: for everybody, or for one account. */
export function chromeExe(env: Record<string, string | undefined>, there: (p: string) => boolean = existsSync): string | null {
  for (const root of [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA]) {
    const exe = root && join(root, "Google", "Chrome", "Application", "chrome.exe");
    if (exe && there(exe)) return exe;
  }
  return null;
}

/** The id the extension has in a Chrome profile, on and working; null = not there. */
export function extensionIn(profileDir: string): string | null {
  for (const file of ["Secure Preferences", "Preferences"]) {
    try {
      const all = (JSON.parse(readFileSync(join(profileDir, file), "utf8")) as { extensions?: { settings?: Record<string, { disable_reasons?: unknown; state?: unknown } | undefined> } }).extensions?.settings;
      for (const id of EXTENSION_IDS) {
        const e = all?.[id];
        const off = e && (e.state === 0 || (Array.isArray(e.disable_reasons) ? e.disable_reasons.length > 0 : !!e.disable_reasons));
        if (e && !off) return id;
      }
    } catch {
      // Not written yet, or being written: not there as far as anyone can say.
    }
  }
  return null;
}

const reg = (...args: string[]): Promise<void> =>
  new Promise((resolve, reject) => execFile("reg.exe", args, { windowsHide: true, timeout: 10_000 }, (err) => (err ? reject(err) : resolve())));

/** Put the host where Chrome finds it; again is harmless. Its name carries its
 *  contents' hash: Windows won't write over one Chrome is running. */
export async function installHost(dir: string, built: string, at: ChromePlace): Promise<void> {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const hash = createHash("sha256").update(readFileSync(built)).digest("hex").slice(0, 8);
  const name = `mafold-import-host-${hash}${at.windows ? ".exe" : ""}`;
  if (!existsSync(join(dir, name))) copyFileSync(built, join(dir, name));
  for (const old of readdirSync(dir)) {
    if (!old.startsWith("mafold-import-host-") || old === name) continue;
    try {
      rmSync(join(dir, old));
    } catch {
      // Still running: the next launch takes it.
    }
  }
  const manifest = {
    name: HOST_NAME,
    description: "Mafold Browser Import",
    path: join(dir, name),
    type: "stdio",
    allowed_origins: EXTENSION_IDS.map((id) => `chrome-extension://${id}/`),
  };
  const place = at.windows ? dir : join(at.base, "NativeMessagingHosts");
  mkdirSync(place, { recursive: true });
  const file = join(place, `${HOST_NAME}.json`);
  writeFileSync(file, JSON.stringify(manifest, null, 2));
  if (at.windows) for (const key of at.test ? [CHROMIUM] : [GOOGLE]) await reg("add", `HKCU\\${key}\\${HOST_NAME}`, "/ve", "/t", "REG_SZ", "/d", file, "/f");
}

/** Nothing comes from Chrome any more: it is told of no host. */
export async function removeHost(at: ChromePlace): Promise<void> {
  if (at.windows) await reg("delete", `HKCU\\${at.test ? CHROMIUM : GOOGLE}\\${HOST_NAME}`, "/f").catch(() => {});
  else rmSync(join(at.base, "NativeMessagingHosts", `${HOST_NAME}.json`), { force: true });
}

/** Open `url` in Chrome, in the profile whose folder is `profile`. */
export function openInChrome(at: ChromePlace, profile: string, url: string, env = process.env): boolean {
  const exe = at.test ?? (at.windows ? chromeExe(env) : null);
  if (!exe) return false;
  const args = [`--profile-directory=${profile}`, ...(at.test ? [`--user-data-dir=${at.base}`, "--no-sandbox"] : []), url];
  try {
    const p = spawn(exe, args, { detached: true, stdio: "ignore" });
    p.on("error", (err) => log("chrome not opened:", String(err)));
    p.unref();
    return true;
  } catch (err) {
    log("chrome not opened:", String(err));
    return false;
  }
}
