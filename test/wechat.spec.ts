// wechat/ without Electron or WeChat: a folder laid out as WeChat 4 lays out
// its own, with pictures sealed here the way it seals them. That a real WeChat's
// files open this way was checked by hand on a real Windows PC (4.1.15).

import { createCipheriv, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/main/log", () => ({ log: () => {} }));
vi.mock("electron", () => ({ app: {}, dialog: {} }));

import { accountNumbers, findStickers, isPicture, movedRoots, openSticker, stickerKey } from "../src/main/wechat/files";
import { WeChatStickers } from "../src/main/wechat";
import { readWeChatIds } from "../src/main/validate";

const NUMBER = "3141592653";
const GIF = Buffer.concat([Buffer.from("GIF89a"), randomBytes(200)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(60)]);

let home: string;
const seal = (plain: Buffer, key: Buffer): Buffer => {
  const c = createCipheriv("aes-128-cbc", key, key);
  return Buffer.concat([c.update(plain), c.final()]);
};
const put = (path: string, b: Buffer | string, seconds?: number): void => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, b);
  if (seconds) utimesSync(path, seconds, seconds);
};
const md5 = (n: number): string => n.toString(16).padStart(32, "0");
/** One account's sticker: `n` names it, and says how new it is. */
const sticker = (folder: string, key: Buffer, n: number, opts: { thumb?: boolean; plain?: Buffer } = {}): void => {
  const dir = join(home, "xwechat_files", folder, "business", "emoticon");
  put(join(dir, "Persist", md5(n).slice(0, 2), md5(n)), seal(opts.plain ?? GIF, key), 1_700_000_000 + n);
  if (opts.thumb !== false) put(join(dir, "Thumb", md5(n).slice(0, 2), `${md5(n)}.thumb`), seal(PNG, key));
};
const numbers = (...names: string[]): void => names.forEach((n) => put(join(home, "net", "kvcomm", n), ""));
const places = () => ({ roots: [home], numbers: [home] });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wechat-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("finding WeChat's stickers", () => {
  it("opens them with the number in a kvcomm file's name, newest first", async () => {
    const key = stickerKey(NUMBER, "wxid_abc");
    sticker("wxid_abc_1f2e", key, 1);
    sticker("wxid_abc_1f2e", key, 3, { thumb: false });
    sticker("wxid_abc_1f2e", key, 2);
    numbers("config.ini", `key_1798000000_2_1_99_3600_7200_input.statistic`, `key_${NUMBER}_12345678_1_99887766_3600_7200_input.statistic`);
    const f = await findStickers(places());
    if (typeof f === "string") throw new Error(f);
    expect(f.key.equals(key)).toBe(true);
    expect(f.files.map((x) => x.path.slice(-1))).toEqual(["3", "2", "1"]);
    expect(f.files.map((x) => x.thumb !== null)).toEqual([false, true, true]);
  });

  it("an account whose folder is its own name, with no tail", async () => {
    sticker("someone", stickerKey(NUMBER, "someone"), 1);
    numbers(`key_${NUMBER}_1.statistic`);
    expect(typeof (await findStickers(places()))).toBe("object");
  });

  it("shows one account's only: the one used last, or the last that opens", async () => {
    const mine = stickerKey(NUMBER, "wxid_mine");
    sticker("wxid_mine_0000", mine, 5);
    sticker("wxid_other_0000", stickerKey("2718281828", "wxid_other"), 9);
    numbers(`key_${NUMBER}_1.statistic`);
    const f = await findStickers(places());
    if (typeof f === "string") throw new Error(f);
    expect(f.files).toHaveLength(1);
    expect(f.key.equals(mine)).toBe(true);
    numbers("key_2718281828_1.statistic");
    const g = await findStickers(places());
    if (typeof g === "string") throw new Error(g);
    expect(g.files).toHaveLength(1);
    expect(g.key.equals(mine)).toBe(false);
  });

  it("says there are none, and says when there are and nothing opens them", async () => {
    expect(await findStickers(places())).toBe("absent");
    sticker("wxid_abc_1f2e", stickerKey(NUMBER, "wxid_abc"), 1);
    expect(await findStickers(places())).toBe("locked");
    numbers("key_1234567890_1.statistic");
    expect(await findStickers(places())).toBe("locked");
  });

  it("reads numbers from every kvcomm near, short counters left out", async () => {
    numbers("key_55555_7_600_input.monitor");
    put(join(home, "radium", "net", "kvcomm", "monitordata_0_66666666"), "");
    expect((await accountNumbers([home])).sort()).toEqual(["55555", "66666666"]);
  });

  it("follows the folder a person moved WeChat's files to", async () => {
    put(join(home, "config", "a.ini"), "D:\\WeChat Files\0");
    put(join(home, "config", "b.ini"), "MyDocument:");
    expect(await movedRoots(join(home, "config"))).toEqual(["D:\\WeChat Files"]);
  });

  it("another key opens nothing", () => {
    const sealed = seal(GIF, stickerKey(NUMBER, "a"));
    expect(isPicture(openSticker(sealed, stickerKey(NUMBER, "a"))!)).toBe(true);
    expect(isPicture(openSticker(sealed, stickerKey(NUMBER, "b")) ?? Buffer.alloc(0))).toBe(false);
    expect(openSticker(sealed.subarray(0, 30), stickerKey(NUMBER, "a"))).toBeNull();
  });
});

describe("what the page gets", () => {
  const setup = (answer: () => boolean) => {
    const key = stickerKey(NUMBER, "wxid_abc");
    sticker("wxid_abc_1f2e", key, 2);
    sticker("wxid_abc_1f2e", key, 1, { thumb: false });
    sticker("wxid_abc_1f2e", key, 3, { plain: Buffer.from("not a picture, whatever opened it") });
    numbers(`key_${NUMBER}_1.statistic`);
    const confirm = vi.fn(async () => answer());
    return { confirm, w: new WeChatStickers(confirm, async () => places()) };
  };

  it("nothing until the person says yes, asked again after a no and once after a yes", async () => {
    let yes = false;
    const { w, confirm } = setup(() => yes);
    expect(await w.list()).toEqual({ ok: false, error: "refused" });
    expect(await w.thumbs(["w0"])).toEqual([null]);
    expect(await w.read("w0")).toBeNull();
    yes = true;
    expect(await w.list()).toEqual({ ok: true, ids: ["w0", "w1", "w2"] });
    await w.list();
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("two clicks at once ask once", async () => {
    const { w, confirm } = setup(() => true);
    await Promise.all([w.list(), w.list()]);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("pictures by the list's names; null for what isn't one, or isn't there", async () => {
    const { w } = setup(() => true);
    await w.list();
    expect(Buffer.from((await w.read("w1"))!).equals(GIF)).toBe(true);
    expect((await w.thumbs(["w2", "w1"])).map((x) => x && Buffer.from(x).equals(PNG))).toEqual([null, true]);
    expect(await w.read("w0")).toBeNull();
    expect(await w.read("w99")).toBeNull();
  });

  it("the bridge takes the list's names and nothing else", () => {
    expect(readWeChatIds(["w0", "w12"])).toEqual(["w0", "w12"]);
    for (const bad of [[], "w0", ["../x"], ["w"], ["w1", 2], Array.from({ length: 61 }, (_, i) => `w${i}`)]) expect(readWeChatIds(bad)).toBeNull();
  });
});
