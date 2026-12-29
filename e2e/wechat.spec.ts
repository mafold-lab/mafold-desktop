// WeChat's stickers in the real shell (cap `wechat-stickers`, macOS and
// Windows): what crosses the bridge, and that a no means nothing does. The
// folder stands in for WeChat's (test/wechat.spec.ts has its shape).

import { createCipheriv, createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

import { launch, startOrigins, type Launched, type Origins } from "./fixtures";

type Host = { caps: string[]; wechat?: { stickers(): Promise<unknown>; thumbs(ids: string[]): Promise<(Uint8Array | null)[]>; read(id: string): Promise<Uint8Array | null> } };

let origins: Origins;
let l: Launched | null = null;
test.beforeAll(async () => {
  origins = await startOrigins();
});
test.afterAll(async () => {
  await origins.close();
});
test.afterEach(async () => {
  await l?.app.close();
  l = null;
});

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
function wechat(): string {
  const dir = mkdtempSync(join(tmpdir(), "wechat-e2e-"));
  const key = createHash("md5").update("3141592653wxid_e2eEMOTICON").digest();
  const c = createCipheriv("aes-128-cbc", key, key);
  const sealed = Buffer.concat([c.update(PNG), c.final()]);
  const name = "ab".repeat(16);
  for (const [at, file] of [["Persist", name], ["Thumb", `${name}.thumb`]]) {
    const d = join(dir, "xwechat_files", "wxid_e2e_0a1b", "business", "emoticon", at, "ab");
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, file), sealed);
  }
  mkdirSync(join(dir, "net", "kvcomm"), { recursive: true });
  writeFileSync(join(dir, "net", "kvcomm", "key_3141592653_1_input.statistic"), "");
  return dir;
}
const start = async (confirm: "yes" | "no"): Promise<Launched> => {
  l = await launch(origins.web, origins.api, { MAFOLD_DESKTOP_TEST_WECHAT: wechat(), MAFOLD_DESKTOP_TEST_CONFIRM: confirm });
  await l.page.waitForSelector("#h");
  return l;
};

test("Linux doesn't offer it", async () => {
  test.skip(process.platform !== "linux");
  const x = await start("yes");
  expect(await x.page.evaluate(() => (window as unknown as { mafoldHost: Host }).mafoldHost.caps.includes("wechat-stickers"))).toBe(false);
});

test("a yes lists them, and their pictures come over", async () => {
  test.skip(process.platform === "linux");
  const x = await start("yes");
  const got = await x.page.evaluate(async () => {
    const h = (window as unknown as { mafoldHost: Host }).mafoldHost;
    const w = h.wechat!;
    const before = await w.read("w0");
    const list = await w.stickers();
    const [thumb] = await w.thumbs(["w0"]);
    const whole = await w.read("w0");
    return { cap: h.caps.includes("wechat-stickers"), before, list, thumb: thumb && [...thumb.slice(1, 4)], whole: whole?.length, odd: await w.thumbs(["../../x"]) };
  });
  expect(got).toEqual({ cap: true, before: null, list: { ok: true, ids: ["w0"] }, thumb: [0x50, 0x4e, 0x47], whole: PNG.length, odd: [] });
});

test("a no gives nothing", async () => {
  test.skip(process.platform === "linux");
  const x = await start("no");
  const got = await x.page.evaluate(async () => {
    const w = (window as unknown as { mafoldHost: Host }).mafoldHost.wechat!;
    return [await w.stickers(), await w.read("w0")];
  });
  expect(got).toEqual([{ ok: false, error: "refused" }, null]);
});
