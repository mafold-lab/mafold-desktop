import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { DownloadItem, Session } from "electron";

import { SavedFiles } from "../src/main/savedFiles";
import { SiteDownloads } from "../src/main/siteDownloads";
import type { SiteDownload } from "../src/shared/desktopHost.generated";

class Item extends EventEmitter {
  received = 0;
  resumable = false;
  cancel = vi.fn(() => this.emit("done", {}, "cancelled"));
  resume = vi.fn();
  constructor(readonly chain: string[], readonly total = 100) { super(); }
  getURL = () => this.chain[this.chain.length - 1];
  getURLChain = () => this.chain;
  getMimeType = () => "image/jpeg";
  getReceivedBytes = () => this.received;
  getTotalBytes = () => this.total;
  canResume = () => this.resumable;
}
const as = (i: Item) => i as unknown as DownloadItem;

function rig() {
  const said: SiteDownload[] = [];
  const savedFiles = new SavedFiles(null, Date.now, () => true);
  const d = new SiteDownloads({ savedFiles, emit: (name, p) => void (name === "site-download" && said.push(JSON.parse(p!))) });
  const ses = { downloadURL: vi.fn() };
  return { d, said, savedFiles, ses, s: ses as unknown as Session };
}

describe("a site's download, told to the page", () => {
  it("begins, moves and ends with a token, never the link or the path", () => {
    const { d, said, savedFiles, s } = rig();
    const i = new Item(["https://a.example/t?key=secret"]);
    d.began(as(i), s, "模板.jpg", "/Users/x/Downloads/模板.jpg", false);
    i.received = 40;
    i.emit("updated", {}, "progressing");
    i.emit("updated", {}, "progressing");
    i.received = 100;
    i.emit("done", {}, "completed");
    expect(said.map((x) => [x.state, x.received])).toEqual([["running", 0], ["running", 40], ["done", 100]]);
    expect(savedFiles.pathOf(said[2].token!)).toBe("/Users/x/Downloads/模板.jpg");
    expect(JSON.stringify(said)).not.toMatch(/secret|Users/);
  });

  it("tries a failed one again in the same row, by the link as first asked", () => {
    const { d, said, ses, s } = rig();
    const i = new Item(["https://a.example/t", "https://cdn.example/signed"]);
    d.began(as(i), s, "a.zip", "/d/a.zip", false);
    i.emit("done", {}, "interrupted");
    expect(said.at(-1)).toMatchObject({ state: "failed", retry: true });
    expect(d.retry(said[0].id)).toBe(true);
    expect(ses.downloadURL).toHaveBeenCalledWith("https://a.example/t");
    d.began(as(new Item(["https://a.example/t", "https://cdn.example/signed2"])), s, "a.zip", "/d/a.zip", false);
    expect(said.at(-1)).toMatchObject({ id: said[0].id, state: "running" });
  });

  it("goes on from where it stopped when it can, and offers nothing for a file only the page can make", () => {
    const { d, said, s } = rig();
    const cut = new Item(["https://a.example/big"]);
    cut.resumable = true;
    d.began(as(cut), s, "big", "/d/big", false);
    cut.emit("updated", {}, "interrupted");
    expect(d.retry(said.at(-1)!.id)).toBe(true);
    expect(cut.resume).toHaveBeenCalled();
    const blob = new Item(["blob:https://a.example/1"]);
    d.began(as(blob), s, "b", "/d/b", false);
    blob.emit("done", {}, "interrupted");
    expect(said.at(-1)!.retry).toBeUndefined();
    expect(d.retry(said.at(-1)!.id)).toBe(false);
  });

  it("cancels, once", () => {
    const { d, said, s } = rig();
    const i = new Item(["https://a.example/t"]);
    d.began(as(i), s, "a", "/d/a", true);
    d.cancel(said[0].id);
    d.cancel(said[0].id);
    expect(i.cancel).toHaveBeenCalledTimes(1);
    expect(said.at(-1)).toMatchObject({ state: "cancelled", incognito: true });
  });
});
