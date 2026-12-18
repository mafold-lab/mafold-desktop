// Mafold's own browser profiles in the real shell (cap `site-profiles`, macOS;
// ops 12-02 「通过profiles来进行管理 … 这个pin我需要是long term的, 跟随profile」):
// the default one always there, one made here a session of its own that a site
// tab may show, its pins kept across a restart, and the browser profiles
// brought in before profiles merged into the default once. Only macOS offers
// it (chrome.ts MAC_ONLY), so the Mac runner is where this runs.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

import { launch, profile, startOrigins, type Launched, type Origins } from "./fixtures";

test.skip(process.platform !== "darwin", "site-profiles is macOS only");

type Pin = { url: string; title: string };
type Info = { id: string; name: string; imports: { source: string }[]; pins: Pin[] };
type Profiles = {
  list(): Promise<Info[]>;
  create(name: string): Promise<Info | null>;
  rename(id: string, name: string): Promise<boolean>;
  remove(id: string): Promise<boolean>;
  setPins(id: string, pins: Pin[]): Promise<boolean>;
};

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

const start = async (dir: string): Promise<Launched> => {
  l = await launch(origins.web, origins.api, { MAFOLD_DESKTOP_USER_DATA: dir });
  await l.page.waitForSelector("#h");
  return l;
};

/** A call on `mafoldHost.profiles`, from the page. */
const call = <T>(x: Launched, method: keyof Profiles, ...args: unknown[]): Promise<T> =>
  x.page.evaluate(([m, a]) => ((window as unknown as { mafoldHost: { profiles: Record<string, (...v: unknown[]) => Promise<unknown>> } }).mafoldHost.profiles[m as string](...(a as unknown[]))), [method, args] as const) as Promise<T>;

test("the default is always there; one made here keeps its name and pins across a restart", async () => {
  const dir = profile({});
  let x = await start(dir);
  expect(await x.page.evaluate(() => (window as unknown as { mafoldHost: { caps: string[] } }).mafoldHost.caps)).toContain("site-profiles");
  expect((await call<Info[]>(x, "list")).map((p) => p.id)).toEqual(["default"]);

  const work = await call<Info>(x, "create", "  Work ");
  expect(work.id).toMatch(/^p-[0-9a-f]{8}$/);
  expect(work.name).toBe("Work");
  expect(await call<boolean>(x, "setPins", "default", [{ url: "https://github.com", title: "GitHub" }])).toBe(true);
  expect(await call<boolean>(x, "setPins", work.id, [{ url: "https://linear.app/", title: "Linear" }])).toBe(true);
  // Never the default, never a link that isn't the web, never an id it didn't make.
  expect(await call<boolean>(x, "remove", "default")).toBe(false);
  expect(await call<boolean>(x, "rename", "default", "Mine")).toBe(false);
  expect(await call<boolean>(x, "setPins", work.id, [{ url: "file:///etc/hosts", title: "x" }])).toBe(false);
  expect(await call<boolean>(x, "setPins", "p-nothere", [])).toBe(false);
  await x.app.close();
  l = null;

  x = await start(dir);
  const after = await call<Info[]>(x, "list");
  expect(after.map((p) => [p.id, p.name, p.pins.map((q) => q.url)])).toEqual([
    ["default", "", ["https://github.com/"]],
    [work.id, "Work", ["https://linear.app/"]],
  ]);
  expect(await call<boolean>(x, "remove", work.id)).toBe(true);
  expect((await call<Info[]>(x, "list")).map((p) => p.id)).toEqual(["default"]);
});

test("a site tab may show a profile made here, and none that isn't", async () => {
  const x = await start(profile({}));
  const work = await call<Info>(x, "create", "Work");
  const guests = () => x.app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((w) => w.getType() === "webview").map((w) => w.id));
  const add = (partition: string) =>
    x.page.evaluate(([src, p]) => {
      document.querySelector("webview")?.remove();
      const w = document.createElement("webview");
      w.setAttribute("src", src);
      w.setAttribute("partition", p);
      w.style.cssText = "position:fixed;left:0;top:0;width:320px;height:240px;display:flex";
      document.body.append(w);
    }, [`${origins.api}/site`, partition] as const);
  await add(`persist:mafold-profile-${work.id}`);
  await expect.poll(async () => (await guests()).length).toBe(1);
  await add("persist:mafold-profile-p-00000000");
  await x.page.waitForTimeout(600);
  expect(await guests()).toHaveLength(0);
});

test("browser profiles brought in before profiles go into the default, once", async () => {
  const dir = profile({ "browser-profiles.json": JSON.stringify({ "chrome:Profile 7": { imported_at: 1700000000, imported_sites: 3, synced_at: 1700000100 } }) });
  const x = await start(dir);
  await expect.poll(async () => (await call<Info[]>(x, "list"))[0].imports.map((i) => i.source)).toEqual(["chrome:Profile 7"]);
  expect(JSON.parse(readFileSync(join(dir, "browser-profiles.json"), "utf8"))).toEqual({});
  expect(existsSync(join(dir, "site-profiles.json"))).toBe(true);
  expect(JSON.parse(readFileSync(join(dir, "site-profiles.json"), "utf8")).merged).toBe(true);
});

test("the merge moves an old session's logins into the default, and a sign-in made here stays", async () => {
  const dir = profile({});
  const OLD = "persist:mafold-profile-chrome-profile-7";
  const SITES = "persist:mafold-sites";
  let x = await start(dir);
  // As an import before profiles left it: logins in the profile's own session.
  await x.app.evaluate(async ({ session }, [old, sites]) => {
    const o = session.fromPartition(old);
    const at = Math.floor(Date.now() / 1000) + 86400;
    await o.cookies.set({ url: "https://github.com/", name: "user_session", value: "from-chrome", expirationDate: at });
    await o.cookies.set({ url: "https://x.com/", name: "auth", value: "from-chrome", expirationDate: at });
    await o.cookies.flushStore();
    // Signed in to x.com in Mafold itself meanwhile.
    const s = session.fromPartition(sites);
    await s.cookies.set({ url: "https://x.com/", name: "auth", value: "mine", expirationDate: at });
    await s.cookies.flushStore();
  }, [OLD, SITES] as const);
  await x.app.close();
  l = null;
  // The shell before profiles: the import on record, nothing merged yet.
  writeFileSync(join(dir, "browser-profiles.json"), JSON.stringify({ "chrome:Profile 7": { imported_at: 1700000000, imported_sites: 2 } }));
  writeFileSync(join(dir, "site-profiles.json"), JSON.stringify({ profiles: [{ id: "default", name: "", pins: [] }], imports: [] }));

  x = await start(dir);
  await expect.poll(async () => (await call<Info[]>(x, "list"))[0].imports.map((i) => i.source)).toEqual(["chrome:Profile 7"]);
  const held = (p: string) =>
    x.app.evaluate(async ({ session }, part) => (await session.fromPartition(part).cookies.get({})).map((c) => `${c.domain} ${c.name}=${c.value}`).sort(), p);
  expect(await held(SITES)).toEqual(["github.com user_session=from-chrome", "x.com auth=mine"]);
  expect(await held(OLD)).toEqual([]);
});
