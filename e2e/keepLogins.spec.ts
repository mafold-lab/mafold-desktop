// A sign-in with no date on its cookie is still there after the app is quit
// and opened again, in the sites' own session; incognito's isn't (ops 12-21
// 「profile应该要长久存续」, browserProfiles/keep.ts).

import { expect, test } from "@playwright/test";

import { launch, profile, startOrigins, type Launched, type Origins } from "./fixtures";

let origins: Origins;
let l: Launched | null = null;
test.beforeAll(async () => void (origins = await startOrigins()));
test.afterAll(async () => void (await origins.close()));
test.afterEach(async () => {
  await l?.app.close();
  l = null;
});

const start = async (dir: string): Promise<Launched> => {
  l = await launch(origins.web, origins.api, { MAFOLD_DESKTOP_USER_DATA: dir });
  await l.page.waitForSelector("#h");
  return l;
};
const names = (x: Launched, partition: string, only: { session?: boolean } = {}) =>
  x.app.evaluate(async ({ session }, [p, o]) => (await session.fromPartition(p).cookies.get(o)).map((c) => c.name).sort(), [partition, only] as const);

test("a login with no date outlives a restart; incognito's doesn't, and a signed-out one stays out", async () => {
  const dir = profile({});
  let x = await start(dir);
  await x.app.evaluate(async ({ session }) => {
    for (const p of ["persist:mafold-sites", "mafold-sites-incognito"]) {
      const c = session.fromPartition(p).cookies;
      await c.set({ url: "https://shop.example/", name: "sid", value: "in", secure: true, httpOnly: true });
      await c.set({ url: "https://shop.example/", name: "gone", value: "x", secure: true });
      await c.remove("https://shop.example/", "gone");
    }
  });
  await expect.poll(() => names(x, "persist:mafold-sites", { session: false })).toEqual(["sid"]);
  await x.app.close();
  l = null;

  x = await start(dir);
  expect(await names(x, "persist:mafold-sites")).toEqual(["sid"]);
  expect(await names(x, "mafold-sites-incognito")).toEqual([]);
});
