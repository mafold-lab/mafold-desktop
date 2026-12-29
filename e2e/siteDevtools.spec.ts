// DevTools on a site's tab, in the real shell: from the site's menu at the
// element under the pointer, by its key and back, in a window of their own —
// and never by the page.

import { expect, test } from "@playwright/test";

import { launch, startOrigins, type Launched, type Origins } from "./fixtures";

let origins: Origins;
let l: Launched;
let id: number;

test.beforeAll(async () => {
  origins = await startOrigins();
});
test.afterAll(async () => {
  await origins.close();
});
test.beforeEach(async () => {
  l = await launch(origins.web, origins.api);
  await l.page.waitForSelector("#h");
  await l.page.evaluate((src) => {
    const w = document.createElement("webview");
    for (const [k, v] of Object.entries({ src, partition: "persist:mafold-sites", allowpopups: "" })) w.setAttribute(k, v);
    w.style.cssText = "position:fixed;left:0;top:0;width:640px;height:480px;display:flex";
    document.body.append(w);
  }, `${origins.api}/site`);
  const found = () =>
    l.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((w) => w.getType() === "webview" && w.getURL().endsWith("/site") && !w.isLoading())?.id ?? 0);
  await expect.poll(found).toBeGreaterThan(0);
  id = await found();
});
test.afterEach(async () => {
  await l.app.close();
});

const opened = () => l.app.evaluate(({ webContents }, i) => webContents.fromId(i)?.isDevToolsOpened() ?? null, id);

/** The key, pressed in the site or in its DevTools. */
const key = (where: "site" | "devtools") =>
  l.app.evaluate(
    ({ webContents }, a) => {
      const site = webContents.fromId(a.id)!;
      const w = a.where === "site" ? site : site.devToolsWebContents!;
      const mac = process.platform === "darwin";
      const send = Object.getPrototypeOf(w).sendInputEvent.bind(w) as Electron.WebContents["sendInputEvent"];
      const ev = mac ? { keyCode: "I", modifiers: ["alt" as const, "meta" as const] } : { keyCode: "F12" };
      w.focus();
      send({ type: "keyDown", ...ev });
      send({ type: "keyUp", ...ev });
    },
    { id, where },
  );

/** What the Elements panel has selected, "" until it is drawn. */
const selected = () =>
  l.app.evaluate(
    ({ webContents }, i) =>
      webContents.fromId(i)?.devToolsWebContents?.executeJavaScript(`(() => {
        let s = "";
        const walk = (r) => r.querySelectorAll("*").forEach((e) => {
          if (!s && e.matches("li.selected")) s = e.textContent.replace(/\\u200b/g, "").trim();
          if (e.shadowRoot) walk(e.shadowRoot);
        });
        walk(document);
        return s;
      })()`) ?? "",
    id,
  ) as Promise<string>;

/** Right-click on an element of the site; the menu's items by label. The menu
 *  itself never goes up: nothing would dismiss it under xvfb. */
async function rightClick(el: string): Promise<string[]> {
  return l.app.evaluate(
    async ({ Menu, webContents }, a) => {
      const w = webContents.fromId(a.id)!;
      const at = (await w.mainFrame.executeJavaScript(
        `(() => { const r = document.querySelector(${JSON.stringify(a.el)}).getBoundingClientRect(); return { x: Math.round(r.left + 20), y: Math.round(r.top + 20) }; })()`,
      )) as { x: number; y: number };
      const up = new Promise<Electron.Menu>((resolve) => {
        Menu.prototype.popup = function (this: Electron.Menu) {
          resolve(this);
        };
      });
      const send = Object.getPrototypeOf(w).sendInputEvent.bind(w) as Electron.WebContents["sendInputEvent"];
      send({ type: "mouseMove", ...at });
      send({ type: "mouseDown", ...at, button: "right", clickCount: 1 });
      send({ type: "mouseUp", ...at, button: "right", clickCount: 1 });
      const menu = await up;
      (globalThis as unknown as { __menu: Electron.Menu }).__menu = menu;
      return menu.items.map((i) => i.label);
    },
    { id, el },
  );
}
const pick = (label: string) =>
  l.app.evaluate((_e, a) => (globalThis as unknown as { __menu: Electron.Menu }).__menu.items.find((i) => i.label === a)!.click(), label);

test("Inspect opens them at the element under the pointer, again at another", async () => {
  expect((await rightClick("#mail")).at(-1)).toBe("Inspect");
  await pick("Inspect");
  await expect.poll(opened).toBe(true);
  await expect.poll(selected, { timeout: 20_000 }).toContain('id="mail"');

  await rightClick("#popup");
  await pick("Inspect");
  await expect.poll(selected).toContain('id="popup"');
});

test("its key opens and closes them, from the site and from their own window", async () => {
  await key("site");
  await expect.poll(opened).toBe(true);
  await key("site");
  await expect.poll(opened).toBe(false);
  await key("site");
  await expect.poll(opened).toBe(true);
  await expect.poll(selected, { timeout: 20_000 }).not.toBe("");
  await key("devtools");
  await expect.poll(opened).toBe(false);
});

test("the page can't open them", async () => {
  const said = await l.page.evaluate(async () => {
    const w = document.querySelector("webview") as unknown as { openDevTools(): unknown; inspectElement(x: number, y: number): unknown };
    const tried = async (f: () => unknown) => {
      try {
        await f();
      } catch {
        /* refused */
      }
    };
    await tried(() => w.openDevTools());
    await tried(() => w.inspectElement(20, 20));
    return true;
  });
  expect(said).toBe(true);
  await l.page.waitForTimeout(800);
  expect(await opened()).toBe(false);
});

test("a link in them opens as a tab; Reload reloads the site, not the page", async () => {
  await l.page.evaluate(() => {
    const w = window as unknown as { __links: string[]; __here: boolean; mafoldHost: { on(e: string, cb: (u: string) => void): () => void } };
    w.__links = [];
    w.__here = true;
    w.mafoldHost.on("open-link", (u) => w.__links.push(u));
  });
  await key("site");
  await expect.poll(selected, { timeout: 20_000 }).not.toBe("");
  await l.app.evaluate(
    ({ webContents }, a) => {
      const w = webContents.fromId(a.id)!;
      w.emit("devtools-open-url", {}, "file:///etc/passwd");
      w.emit("devtools-open-url", {}, a.url);
    },
    { id, url: `${origins.api}/opened` },
  );
  await expect.poll(() => l.page.evaluate(() => (window as unknown as { __links: string[] }).__links)).toEqual([`${origins.api}/opened`]);

  await l.app.evaluate(async ({ Menu, webContents }, i) => {
    const site = webContents.fromId(i)!;
    await site.mainFrame.executeJavaScript("window.__before = true");
    // Whoever has the keyboard under xvfb, theirs is the window in front here.
    webContents.getFocusedWebContents = () => site.devToolsWebContents;
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const m of items) {
        if (m.label === "Reload") return m;
        const sub = m.submenu ? find(m.submenu.items) : undefined;
        if (sub) return sub;
      }
      return undefined;
    };
    find(Menu.getApplicationMenu()!.items)!.click();
  }, id);
  await expect
    .poll(() => l.app.evaluate(({ webContents }, i) => webContents.fromId(i)!.mainFrame.executeJavaScript("document.readyState === 'complete' && !window.__before"), id))
    .toBe(true);
  expect(await l.page.evaluate(() => (window as unknown as { __here?: boolean }).__here)).toBe(true);
});
