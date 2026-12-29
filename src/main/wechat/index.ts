// The stickers WeChat keeps here, for Settings ▸ Stickers (cap `wechat-stickers`,
// macOS and Windows; ops 12-28). files.ts finds and opens them; this keeps what
// was found while the page is choosing, and hands over the pictures it names.
//
// The person says yes first, in the shell's own dialog, once per launch: a page
// must not be able to read another app's files by asking. The page gets the
// stickers under names made up here, never a path, the account or the key, and
// nothing leaves the computer until it uploads what the person picked.

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { app, dialog } from "electron";

import { log } from "../log";
import type { Shell } from "../shell";
import type { WeChatStickersResult } from "../../shared/desktopHost.generated";
import { findStickers, isPicture, movedRoots, NoAccess, openSticker, type StickerFile, type WeChatPlaces } from "./files";

/** Where WeChat 4 keeps its files on this system. */
async function places(os: "macos" | "windows"): Promise<WeChatPlaces> {
  if (os === "windows") {
    const data = join(app.getPath("appData"), "Tencent", "xwechat");
    return { roots: [app.getPath("documents"), ...(await movedRoots(join(data, "config")))], numbers: [data] };
  }
  const box = join(homedir(), "Library", "Containers", "com.tencent.xinWeChat", "Data");
  return { roots: [join(box, "Documents")], numbers: [join(box, "Documents", "app_data"), join(box, "Library", "Application Support", "com.tencent.xinWeChat")] };
}

/** The question, in words the page can't choose. */
export function wechatConfirm(shell: Shell): () => Promise<boolean> {
  return async () => {
    const test = shell.cfg.test?.confirm;
    if (test) return test === "yes";
    const f = (k: string) => shell.strings.frozen(k);
    shell.showWindow();
    const options = {
      type: "question" as const,
      message: f("desktop.wechat.ask"),
      detail: f("desktop.wechat.detail"),
      buttons: [f("desktop.wechat.ok"), f("desktop.wechat.cancel")],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    };
    const win = shell.window;
    const r = await (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
    return r.response === 0;
  };
}

export class WeChatStickers {
  private files: StickerFile[] = [];
  private key: Buffer | null = null;
  private allowed = false;
  /** One question, and one look, at a time: a second click gets the first's answer. */
  private looking: Promise<WeChatStickersResult> | null = null;

  constructor(
    private readonly confirm: () => Promise<boolean>,
    private readonly where: () => Promise<WeChatPlaces>,
  ) {}

  static on(shell: Shell, os: "macos" | "windows"): WeChatStickers {
    const at = shell.cfg.test?.wechat;
    return new WeChatStickers(wechatConfirm(shell), at ? async () => ({ roots: [at], numbers: [at] }) : () => places(os));
  }

  list(): Promise<WeChatStickersResult> {
    this.looking ??= this.look().finally(() => (this.looking = null));
    return this.looking;
  }

  private async look(): Promise<WeChatStickersResult> {
    if (!this.allowed && !(await this.confirm())) return { ok: false, error: "refused" };
    this.allowed = true;
    try {
      const found = await findStickers(await this.where());
      if (typeof found === "string") return { ok: false, error: found };
      this.files = found.files;
      this.key = found.key;
      return { ok: true, ids: found.files.map((_f, i) => `w${i}`) };
    } catch (err) {
      if (err instanceof NoAccess) return { ok: false, error: "no-access" };
      // The kind of error only: its message would name the person's folders.
      log("wechat stickers not listed:", (err as NodeJS.ErrnoException)?.code ?? (err as Error)?.name);
      return { ok: false, error: "failed" };
    }
  }

  /** The small pictures of these, in their order; null for one WeChat has none of. */
  thumbs(ids: readonly string[]): Promise<(Uint8Array | null)[]> {
    return Promise.all(ids.map((id) => this.open(this.at(id)?.thumb ?? null)));
  }

  /** One sticker as WeChat keeps it: a picture anyone opens, or its own `wxgf`. */
  read(id: string): Promise<Uint8Array | null> {
    return this.open(this.at(id)?.path ?? null);
  }

  private at(id: string): StickerFile | undefined {
    return this.files[Number(id.slice(1))];
  }

  private async open(path: string | null): Promise<Uint8Array | null> {
    if (!path || !this.key) return null;
    const sealed = await readFile(path).catch(() => null);
    const plain = sealed && openSticker(sealed, this.key);
    return plain && isPicture(plain) ? new Uint8Array(plain) : null;
  }
}
