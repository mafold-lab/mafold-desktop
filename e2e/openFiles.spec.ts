// A Download opened in another program (cap `open-files`, openFile.ts), in the
// real shell: the page hands a file over to save (as lib/statusIsland.ts does),
// gets its token, and asks for it to be opened — by token only. Opening is
// written to externalLog here instead of done. A program is never opened, a
// file moved away since is said to be missing, and a made-up token is nothing.

import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

import { launch, startOrigins, type Launched, type Origins } from "./fixtures";

let origins: Origins;
let l: Launched;

test.beforeAll(async () => {
  origins = await startOrigins();
});
test.afterAll(async () => {
  await origins.close();
});
test.beforeEach(async () => {
  l = await launch(origins.web, origins.api);
  await l.page.waitForSelector("#h");
});
test.afterEach(async () => {
  await l.app.close();
});

declare const mafoldHost: {
  caps: string[];
  downloads?: {
    saved(blob: string): Promise<string | null>;
    open?(token: string, how?: "default" | "with"): Promise<string>;
  };
};

/** The page hands `name` over to save and gets the shell's token for it. */
const handOver = (name: string) =>
  l.page.evaluate(async (n) => {
    const href = URL.createObjectURL(new Blob(["hello"], { type: "application/octet-stream" }));
    const a = document.createElement("a");
    a.href = href;
    a.download = n;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return mafoldHost.downloads!.saved(href);
  }, name);

const open = (token: string, how: "default" | "with" = "default") => l.page.evaluate((a) => mafoldHost.downloads!.open!(a.token, a.how), { token, how });
const logged = () => {
  try {
    return readFileSync(l.dirs.externalLog, "utf8").split("\n").filter((x) => x.startsWith("file\t"));
  } catch {
    return [];
  }
};

test("a file handed over opens by its token, the default way and after asking", async () => {
  expect(await l.page.evaluate(() => mafoldHost.caps.includes("open-files") && typeof mafoldHost.downloads?.open)).toBe("function");
  const token = await handOver("deck.key");
  expect(token).toMatch(/^[0-9a-f]{32}$/);
  expect(await open(token!)).toBe("opened");
  // The shell's once-a-second limit, apart from links.
  await l.page.waitForTimeout(1_100);
  expect(await open(token!, "with")).toBe("opened");
  expect(logged()).toEqual([`file\tdefault\t${join(l.dirs.downloads, "deck.key")}`, `file\twith\t${join(l.dirs.downloads, "deck.key")}`]);
});

test("a program is never opened, a file moved away is missing, a made-up token is nothing", async () => {
  const exe = await handOver("Setup.exe");
  expect(exe).toMatch(/^[0-9a-f]{32}$/);
  expect(await open(exe!)).toBe("refused");

  const doc = await handOver("notes.docx");
  rmSync(join(l.dirs.downloads, "notes.docx"));
  await l.page.waitForTimeout(1_100);
  expect(await open(doc!)).toBe("missing");
  expect(await open("f".repeat(32))).toBe("missing");
  expect(await open("../../etc/passwd")).toBe("missing");
  expect(logged()).toEqual([]);
});
