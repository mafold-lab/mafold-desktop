// What a site on a tab downloads, told to the page as it goes (cap
// `site-downloads`, ops 12-22 «现在似乎下载功能是不行的»: the file was saved
// nine times over and nothing on screen had said so). `guardDownloads`
// (security.ts) saves it; this says how far it is, and has the person's hands
// on it: cancel, and try again once it failed.
//
// The page never hears the link or the path: a name, the bytes, and once it is
// in a token (savedFiles.ts) it can open, show or copy the file by.

import type { DownloadItem, Session } from "electron";

import type { SavedFiles } from "./savedFiles";
import type { HostEventName, SiteDownload } from "../shared/desktopHost.generated";

/** The most kept to cancel or retry; past it the oldest finished are let go. */
export const MAX_DOWNLOADS = 200;

export interface SiteDownloadsShell {
  emit(name: HostEventName, payload?: string): void;
  readonly savedFiles: SavedFiles | null | undefined;
}

interface Held {
  item: DownloadItem;
  ses: Session;
  /** Said last, so the same thing isn't said twice. */
  said: string;
  over: boolean;
}

/** The link as it was asked for, before any redirect. */
const firstLink = (item: DownloadItem): string => item.getURLChain()[0] ?? item.getURL();

export class SiteDownloads {
  private held = new Map<string, Held>();
  /** Links asked for again: the row each goes on in. */
  private again = new Map<string, string>();
  private seq = 0;

  constructor(private readonly shell: SiteDownloadsShell) {}

  /** A site's download began, and is being saved as `name` at `path`. */
  began(item: DownloadItem, ses: Session, name: string, path: string, incognito: boolean): void {
    const link = firstLink(item);
    const id = this.again.get(link) ?? `site-${++this.seq}`;
    this.again.delete(link);
    const held: Held = { item, ses, said: "", over: false };
    this.held.set(id, held);
    this.trim();
    const say = (state: SiteDownload["state"], token?: string) => {
      const d: SiteDownload = {
        id,
        name,
        mime: item.getMimeType(),
        state,
        received: item.getReceivedBytes(),
        total: item.getTotalBytes(),
        ...(incognito ? { incognito: true as const } : {}),
        ...(state === "failed" && this.canRetry(held) ? { retry: true as const } : {}),
        ...(token ? { token } : {}),
      };
      const json = JSON.stringify(d);
      if (json === held.said) return;
      held.said = json;
      this.shell.emit("site-download", json);
    };
    say("running");
    // `interrupted` here can still go on: it has failed for now, and Retry
    // picks it up where it stopped.
    item.on("updated", (_e, state) => say(state === "interrupted" ? "failed" : "running"));
    item.once("done", (_e, state) => {
      held.over = true;
      if (state === "completed") return say("done", this.shell.savedFiles?.keep(path, !incognito));
      say(state === "cancelled" ? "cancelled" : "failed");
      if (state === "cancelled") this.held.delete(id);
    });
  }

  cancel(id: string): void {
    const h = this.held.get(id);
    if (h && !h.over) h.item.cancel();
  }

  /** Once more: from where it stopped if it can, else from the start. */
  retry(id: string): boolean {
    const h = this.held.get(id);
    if (!h || !this.canRetry(h)) return false;
    if (!h.over) {
      h.item.resume();
      return true;
    }
    const link = firstLink(h.item);
    this.again.set(link, id);
    h.ses.downloadURL(link);
    return true;
  }

  /** A file the page made itself (`blob:`, `data:`) is made again by it only. */
  private canRetry(h: Held): boolean {
    return h.over ? /^https?:/i.test(h.item.getURL()) : h.item.canResume();
  }

  private trim(): void {
    for (const [id, h] of this.held) {
      if (this.held.size <= MAX_DOWNLOADS) return;
      if (h.over) this.held.delete(id);
    }
  }
}

/** What the page may name one by. */
export const isSiteDownloadId = (v: unknown): v is string => typeof v === "string" && /^site-\d{1,9}$/.test(v);

