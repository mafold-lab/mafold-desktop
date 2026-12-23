// ⌘W in the main window (cap `close-tab-key`, ops 12-22 「cmd + w似乎会把Mafold从
// 前台关掉 但是在inappbrowser的时候 是关掉当前tab」): while the page has a tab on
// screen the key comes to it as `close-tab`, from inside a cross-origin frame
// too, and the window stays; with none it is the window's, as before.

import { expect, test } from "@playwright/test";

import { apiFrame, launch, startOrigins, type Launched, type Origins } from "./fixtures";

type Hooks = { page(): Electron.WebContents; window(): Electron.BaseWindow };

let origins: Origins;
let l: Launched;

test.beforeEach(async () => {
  origins = await startOrigins();
  l = await launch(origins.web, origins.api);
  await listen();
});
/** What the page hears: the shell's commands, and the key itself. */
const listen = () =>
  l.page.evaluate(() => {
    const w = window as unknown as { __cmds: string[]; __keys: number; mafoldHost: { on(n: string, f: (c: string) => void): void } };
    w.__cmds = [];
    w.__keys = 0;
    w.mafoldHost.on("command", (c) => w.__cmds.push(c));
    window.addEventListener("keydown", (e) => {
      if (e.key.toLowerCase() === "w") w.__keys++;
    });
  });
test.afterEach(async () => {
  await l?.app.close();
  await origins?.close();
});

const say = (on: boolean) => l.page.evaluate((v) => (window as unknown as { mafoldHost: { setCloseTabKey(on: boolean): void } }).mafoldHost.setCloseTabKey(v), on);
const heard = () => l.page.evaluate(() => { const w = window as unknown as { __cmds: string[]; __keys: number }; return { cmds: w.__cmds, keys: w.__keys }; });
const press = () =>
  l.app.evaluate(() => {
    const page = (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.page();
    page.focus();
    const mod = process.platform === "darwin" ? "meta" : "control";
    page.sendInputEvent({ type: "keyDown", keyCode: "W", modifiers: [mod] });
    page.sendInputEvent({ type: "keyUp", keyCode: "W", modifiers: [mod] });
  });

test("with a tab on screen ⌘W is the tab's, inside a frame too, and the page never gets it twice", async () => {
  await say(true);
  await press();
  await expect.poll(heard).toEqual({ cmds: ["close-tab"], keys: 0 });
  await (await apiFrame(l.page, origins.api)).evaluate(() => window.focus());
  await expect.poll(() => l.page.evaluate(() => document.activeElement?.id)).toBe("xo");
  await press();
  await expect.poll(heard).toEqual({ cmds: ["close-tab", "close-tab"], keys: 0 });
});

test("with no tab, and after a reload, the key is the page's and the window's again", async () => {
  await say(true);
  await say(false);
  // The page takes it here, so the menu's Close doesn't end the test's window.
  const take = () => l.page.evaluate(() => window.addEventListener("keydown", (e) => e.preventDefault()));
  await take();
  await press();
  await expect.poll(heard).toEqual({ cmds: [], keys: 1 });
  await say(true);
  await l.page.reload();
  await listen();
  await take();
  await press();
  await expect.poll(heard).toEqual({ cmds: [], keys: 1 });
});
