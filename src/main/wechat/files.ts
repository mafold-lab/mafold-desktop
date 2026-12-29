// The stickers WeChat keeps on this computer: where its files are, and the key
// that opens them. Only ever reads; WeChat needn't be running, and its memory
// is never looked at.
//
// WeChat 4 keeps every sticker it has shown in `business/emoticon` of the
// account's folder: `Persist/<2 hex>/<md5>` whole, `Thumb/<2 hex>/<md5>.thumb`
// small, each AES-128-CBC with the key as the IV. The key is
// md5(<account number> + <wxid> + "EMOTICON"). The wxid is the account folder's
// name without its 4-hex tail; the number stands in the names of the files in
// `net/kvcomm` (`key_<number>_….statistic`), among other numbers, so each is
// tried on a sticker until one opens. Windows' and the Mac's are the same but
// for where they sit.

import { createDecipheriv, createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

/** Where WeChat keeps things: the folders that hold `xwechat_files`, and those
 *  to look in for `kvcomm`. */
export interface WeChatPlaces {
  roots: string[];
  numbers: string[];
}

export interface StickerFile {
  path: string;
  thumb: string | null;
  mtime: number;
}

/** The biggest file read as a sticker. */
export const MAX_STICKER_BYTES = 32 * 1024 * 1024;

const MD5 = /^[0-9a-f]{32}$/;
/** An account's number: a 32-bit one. Shorter runs of digits are counters. */
const NUMBERS = /(?<![0-9A-Za-z])\d{5,10}(?![0-9A-Za-z])/g;

const isNoAccess = (err: unknown): boolean => ["EPERM", "EACCES"].includes((err as NodeJS.ErrnoException)?.code ?? "");

/** The system kept WeChat's folder from us (macOS asks the person first). */
export class NoAccess extends Error {}

/** A folder's entries; none when it isn't there. */
async function entries(dir: string): Promise<{ name: string; dir: boolean }[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).map((e) => ({ name: e.name, dir: e.isDirectory() }));
  } catch (err) {
    if (isNoAccess(err)) throw new NoAccess(dir);
    return [];
  }
}

/** Where a person moved WeChat's files on Windows: each `config/*.ini` holds
 *  the folder and nothing else, or `MyDocument:` for Documents. */
export async function movedRoots(config: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await entries(config)) {
    if (e.dir || !e.name.endsWith(".ini")) continue;
    const path = (await readFile(join(config, e.name)).catch(() => Buffer.alloc(0))).toString("utf8").replace(/[\0\r\n]+$/, "").trim();
    if (path.length < 1024 && /^[A-Za-z]:[\\/]/.test(path)) out.push(path);
  }
  return out;
}

/** Every number in the names of the files in a `kvcomm` under these folders. */
export async function accountNumbers(places: readonly string[]): Promise<string[]> {
  const out = new Set<string>();
  const look = async (dir: string, depth: number): Promise<void> => {
    for (const e of await entries(dir)) {
      if (!e.dir) continue;
      if (e.name !== "kvcomm") {
        if (depth > 0) await look(join(dir, e.name), depth - 1);
        continue;
      }
      for (const f of await entries(join(dir, e.name))) for (const n of f.name.replaceAll("_", " ").match(NUMBERS) ?? []) out.add(n);
    }
  };
  for (const p of places) await look(p, 2);
  return [...out];
}

export const stickerKey = (number: string, wxid: string): Buffer => createHash("md5").update(`${number}${wxid}EMOTICON`).digest();

/** One of WeChat's sticker files, opened; null when the key is another's. */
export function openSticker(sealed: Buffer, key: Buffer): Buffer | null {
  if (sealed.length === 0 || sealed.length % 16 !== 0) return null;
  try {
    const d = createDecipheriv("aes-128-cbc", key, key);
    return Buffer.concat([d.update(sealed), d.final()]);
  } catch {
    return null;
  }
}

const starts = (b: Buffer, ...bytes: number[]): boolean => bytes.every((x, i) => b[i] === x);
/** A picture, by its first bytes: WeChat's own `wxgf`, or a kind anyone opens. */
export const isPicture = (b: Buffer): boolean =>
  b.length > 16 && (b.subarray(0, 4).toString("latin1") === "wxgf" || starts(b, 0x89, 0x50, 0x4e, 0x47) || starts(b, 0x47, 0x49, 0x46, 0x38) || starts(b, 0xff, 0xd8, 0xff) || (starts(b, 0x52, 0x49, 0x46, 0x46) && b.subarray(8, 12).toString("latin1") === "WEBP"));

/** The account's id, from its folder: `<wxid>_<4 hex>`, or the name itself. */
const wxids = (folder: string): string[] => {
  const cut = folder.replace(/_[0-9a-f]{4}$/, "");
  return cut === folder ? [folder] : [cut, folder];
};

/** The account's stickers, newest first, each with its small picture. */
async function stickersIn(emoticon: string): Promise<StickerFile[]> {
  const thumbs = new Set<string>();
  for (const d of await entries(join(emoticon, "Thumb"))) if (d.dir) for (const f of await entries(join(emoticon, "Thumb", d.name))) thumbs.add(join(d.name, f.name));
  const paths: { path: string; thumb: string | null }[] = [];
  for (const d of await entries(join(emoticon, "Persist"))) {
    if (!d.dir) continue;
    for (const f of await entries(join(emoticon, "Persist", d.name))) {
      if (f.dir || !MD5.test(f.name)) continue;
      const thumb = join(d.name, `${f.name}.thumb`);
      paths.push({ path: join(emoticon, "Persist", d.name, f.name), thumb: thumbs.has(thumb) ? join(emoticon, "Thumb", thumb) : null });
    }
  }
  const out: StickerFile[] = [];
  for (let i = 0; i < paths.length; i += 64) {
    const some = await Promise.all(
      paths.slice(i, i + 64).map(async (p) => {
        const s = await stat(p.path).catch(() => null);
        return s && s.size > 0 && s.size <= MAX_STICKER_BYTES ? { ...p, mtime: s.mtimeMs } : null;
      }),
    );
    for (const s of some) if (s) out.push(s);
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

/** The key that opens these, tried on up to three of them. */
async function keyFor(folder: string, files: readonly StickerFile[], numbers: readonly string[]): Promise<Buffer | null> {
  const tries: Buffer[] = [];
  for (const f of files.slice(0, 3)) {
    const b = await readFile(f.path).catch(() => null);
    if (b) tries.push(b);
  }
  for (const wxid of wxids(folder)) {
    for (const n of numbers) {
      const key = stickerKey(n, wxid);
      if (tries.some((b) => isPicture(openSticker(b, key) ?? Buffer.alloc(0)))) return key;
    }
  }
  return null;
}

export type Found = { files: StickerFile[]; key: Buffer } | "absent" | "locked";

/** The stickers of the account used last whose key is on this computer. More
 *  than one account can have files here; one person's import never shows
 *  another's. `absent`: no account has a sticker. */
export async function findStickers(places: WeChatPlaces): Promise<Found> {
  const accounts: { folder: string; files: StickerFile[] }[] = [];
  for (const root of new Set(places.roots)) {
    const all = join(root, "xwechat_files");
    for (const e of await entries(all)) {
      if (!e.dir) continue;
      const files = await stickersIn(join(all, e.name, "business", "emoticon"));
      if (files.length) accounts.push({ folder: e.name, files });
    }
  }
  if (!accounts.length) return "absent";
  accounts.sort((a, b) => b.files[0].mtime - a.files[0].mtime);
  const numbers = await accountNumbers(places.numbers);
  for (const a of accounts) {
    const key = await keyFor(a.folder, a.files, numbers);
    if (key) return { files: a.files, key };
  }
  return "locked";
}
