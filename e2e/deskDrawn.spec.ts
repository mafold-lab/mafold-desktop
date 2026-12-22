// The Desk the main page draws (`desk-drawn`, deskWindow.ts), in the real
// shell: the page opens its window itself, once, and writes into it — a site
// on a tab there is a `<webview>` of that document; the page works its lights;
// a link pressed in it is a link, not a navigation; ⌘R there empties nothing;
// closing it puts it away, kept and out of sight, and showing it again is
// instant; and when the main page reloads, the Desk goes with it. The fixture
// page plays the web app.

import { expect, test } from "@playwright/test";

import { launch, startOrigins, windowPages, type Launched, type Origins } from "./fixtures";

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
  deskControl?(action: string): void;
  on(name: string, cb: (payload: never) => void): () => void;
};
declare const window: Window & { __desk: Window | null; __deskEvents: unknown[] };

const SITE_PARTITION = "persist:mafold-sites";

type Hooks = { deskOpen(): boolean; deskShown(): boolean; deskDrawn(): Electron.WebContents | null };
const deskOpen = () => l.app.evaluate(() => (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskOpen());
const deskShown = () => l.app.evaluate(() => (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskShown());
const drawnBounds = () =>
  l.app.evaluate(({ BrowserWindow }) => {
    const page = (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskDrawn();
    const w = page ? BrowserWindow.fromWebContents(page) : null;
    return w ? { ...w.getBounds(), visible: w.isVisible(), minimized: w.isMinimized(), title: w.getTitle() } : null;
  });

/** The page opens the Desk's window as the web app does, and writes in it. */
const openDrawn = () =>
  l.page.evaluate(() => {
    const w = window.open("about:blank", "mafold-desk");
    window.__desk = w;
    if (!w) return null;
    w.document.title = "Desk";
    const h = w.document.createElement("h1");
    h.id = "desk";
    h.textContent = "drawn";
    w.document.body.appendChild(h);
    mafoldHost.deskControl?.("show");
    return { title: w.document.title, host: typeof (w as unknown as { mafoldHost?: unknown }).mafoldHost };
  });

test("the main page opens the Desk's window itself and draws in it; a second open is refused", async () => {
  expect(await l.page.evaluate(() => mafoldHost.caps.includes("desk-drawn"))).toBe(true);
  expect(await l.page.evaluate(() => typeof mafoldHost.deskControl)).toBe("function");
  const t0 = Date.now();
  const drawn = await openDrawn();
  expect(drawn?.title).toBe("Desk");
  await expect.poll(deskOpen).toBe(true);
  console.log("drawn desk window up in", Date.now() - t0, "ms; host in it:", drawn?.host);
  const b = await drawnBounds();
  expect(b?.visible).toBe(true);
  expect(b?.title).toBe("Desk");
  // The page's own: what it wrote is there, from its side.
  expect(await l.page.evaluate(() => window.__desk?.document.getElementById("desk")?.textContent)).toBe("drawn");
  // One at most: another open under the name is refused, and the first stands.
  const again = await l.page.evaluate(() => {
    const w = window.open("https://example.com/", "mafold-desk");
    return w === null || w === window.__desk;
  });
  expect(again).toBe(true);
  expect(await l.page.evaluate(() => window.__desk?.document.getElementById("desk")?.textContent)).toBe("drawn");
  expect(windowPages(l.app).length).toBeLessThanOrEqual(2);
});

test("an agent's tab brings it up without the keyboard (`reveal`), and only if it was out of sight", async () => {
  // Asked before the window is there: it comes up once it is.
  await l.page.evaluate(() => {
    mafoldHost.deskControl?.("reveal");
    window.__desk = window.open("about:blank", "mafold-desk");
  });
  await expect.poll(deskOpen).toBe(true);
  await expect.poll(deskShown).toBe(true);
  const focused = () =>
    l.app.evaluate(({ BrowserWindow }) => {
      const page = (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskDrawn();
      return BrowserWindow.fromWebContents(page!)!.isFocused();
    });
  expect(await focused()).toBe(false);
  // Put away, then revealed: up again, still without the keyboard.
  await l.page.evaluate(() => mafoldHost.deskControl?.("hide"));
  await expect.poll(deskShown).toBe(false);
  await l.page.evaluate(() => mafoldHost.deskControl?.("reveal"));
  await expect.poll(deskShown).toBe(true);
  expect(await focused()).toBe(false);
  // Minimized by the person, it stays so (minimizing needs a window
  // manager, which the Linux runner has none of).
  if (process.platform === "darwin") {
    await l.page.evaluate(() => mafoldHost.deskControl?.("minimize"));
    await expect.poll(async () => (await drawnBounds())?.minimized).toBe(true);
    await l.page.evaluate(() => mafoldHost.deskControl?.("reveal"));
    await new Promise((r) => setTimeout(r, 300));
    expect((await drawnBounds())?.minimized).toBe(true);
  }
});

test("made ahead it stays out of sight; closed it is put away, kept, and comes back at once", async () => {
  // Made as the web app does a moment after it starts: nothing on screen.
  await l.page.evaluate(() => {
    window.__deskEvents = [];
    mafoldHost.on("desk-window", (s) => window.__deskEvents.push(s));
    window.__desk = window.open("about:blank", "mafold-desk");
  });
  await expect.poll(deskOpen).toBe(true);
  expect(await deskShown()).toBe(false);
  // A tap: the tab is written, then the window comes up.
  await l.page.evaluate(() => {
    const h = window.__desk!.document.createElement("h1");
    h.id = "desk";
    h.textContent = "drawn";
    window.__desk!.document.body.appendChild(h);
    mafoldHost.deskControl?.("show");
  });
  await expect.poll(deskShown).toBe(true);
  // Its red light: put away, the same document kept.
  await l.page.evaluate(() => mafoldHost.deskControl?.("hide"));
  await expect.poll(deskShown).toBe(false);
  expect(await deskOpen()).toBe(true);
  expect(await l.page.evaluate(() => !window.__desk?.closed && window.__desk?.document.getElementById("desk")?.textContent)).toBe("drawn");
  // Again: only showing it.
  const t0 = Date.now();
  await l.page.evaluate(() => mafoldHost.deskControl?.("show"));
  await expect.poll(deskShown, { intervals: [10] }).toBe(true);
  console.log("kept desk shown again in", Date.now() - t0, "ms");
  // Its close button (⌘W, Alt+F4): the shell puts it away and says so.
  await l.app.evaluate(({ BrowserWindow }) => {
    const page = (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskDrawn();
    BrowserWindow.fromWebContents(page!)!.close();
  });
  await expect.poll(deskShown).toBe(false);
  expect(await deskOpen()).toBe(true);
  await expect.poll(() => l.page.evaluate(() => window.__deskEvents)).toContainEqual({ fullscreen: false, hidden: true });
  expect(await l.page.evaluate(() => window.__desk?.closed)).toBe(false);
  // Only one, still: another open under the name doesn't make a second.
  await l.page.evaluate(() => window.open("https://example.com/", "mafold-desk"));
  expect(windowPages(l.app).length).toBeLessThanOrEqual(2);
});

test("a site on a tab there is a <webview> of its document", async () => {
  await openDrawn();
  await expect.poll(deskOpen).toBe(true);
  const src = `${origins.api}/site`;
  const loaded = await l.page.evaluate(
    ([src, partition]) =>
      new Promise<unknown>((resolve) => {
        const d = window.__desk!.document;
        const tag = d.createElement("webview") as HTMLElement & { getURL?: () => string };
        tag.setAttribute("src", src);
        tag.setAttribute("partition", partition);
        tag.style.cssText = "display:flex;width:400px;height:300px";
        tag.addEventListener("did-finish-load", () => resolve({ ok: true, url: tag.getURL?.() }));
        tag.addEventListener("did-fail-load", () => resolve({ ok: false }));
        setTimeout(() => resolve({ ok: false, why: "timeout" }), 15_000);
        d.body.appendChild(tag);
      }),
    [src, SITE_PARTITION],
  );
  console.log("webview", JSON.stringify(loaded), await l.page.evaluate(() => { const t = window.__desk!.document.querySelector("webview"); return [t?.constructor.name, typeof (t as unknown as { getWebContentsId?: unknown })?.getWebContentsId]; }));
  expect(loaded).toMatchObject({ ok: true });
  const guests = await l.app.evaluate(({ webContents }) => {
    const desk = (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskDrawn();
    return webContents.getAllWebContents().filter((w) => w.getType() === "webview").map((w) => ({ inDesk: w.hostWebContents === desk, session: w.session === desk?.session }));
  });
  expect(guests).toEqual([{ inDesk: true, session: false }]);
});

test("the page works its lights", async () => {
  await openDrawn();
  await expect.poll(deskOpen).toBe(true);
  // Minimizing needs a window manager, which the Linux runner has none of.
  if (process.platform === "darwin") {
    await l.page.evaluate(() => mafoldHost.deskControl?.("minimize"));
    await expect.poll(async () => (await drawnBounds())?.minimized).toBe(true);
  }
  await l.page.evaluate(() => mafoldHost.deskControl?.("show"));
  await expect.poll(async () => (await drawnBounds())?.minimized).toBe(false);
  await l.page.evaluate(() => mafoldHost.deskControl?.("close"));
  await expect.poll(deskOpen).toBe(false);
  // The shell knows first; the page that opened it hears a moment later, from another process.
  await expect.poll(() => l.page.evaluate(() => window.__desk?.closed)).toBe(true);
  // Shut, it can open again.
  await openDrawn();
  await expect.poll(deskOpen).toBe(true);
});

test("a link pressed in it is a link: the document stays", async () => {
  await openDrawn();
  await expect.poll(deskOpen).toBe(true);
  await l.page.evaluate((href) => {
    const d = window.__desk!.document;
    const a = d.createElement("a");
    a.id = "out";
    a.href = href;
    a.textContent = "out";
    d.body.appendChild(a);
    a.click();
  }, `${origins.api}/elsewhere`);
  await new Promise((r) => setTimeout(r, 500));
  expect(await l.page.evaluate(() => window.__desk?.document.getElementById("desk")?.textContent)).toBe("drawn");
  expect(await l.app.evaluate(() => (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskDrawn()?.getURL())).toBe("about:blank");
});

test("when the main page reloads, the Desk goes with it", async () => {
  await openDrawn();
  await expect.poll(deskOpen).toBe(true);
  await l.page.reload();
  await l.page.waitForSelector("#h");
  await expect.poll(deskOpen).toBe(false);
});

test("it comes back where it was left", async () => {
  await openDrawn();
  await expect.poll(deskOpen).toBe(true);
  const at = { x: 140, y: 120, width: 900, height: 640 };
  await l.app.evaluate(({ BrowserWindow }, b) => {
    const page = (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskDrawn();
    BrowserWindow.fromWebContents(page!)!.setBounds(b);
  }, at);
  await new Promise((r) => setTimeout(r, 800));
  await l.page.evaluate(() => mafoldHost.deskControl?.("close"));
  await expect.poll(deskOpen).toBe(false);
  // The page opens another once it has seen this one end, as the web app does.
  await expect.poll(() => l.page.evaluate(() => window.__desk?.closed)).toBe(true);
  await openDrawn();
  await expect.poll(deskOpen).toBe(true);
  const b = await drawnBounds();
  expect({ width: b?.width, height: b?.height }).toEqual({ width: at.width, height: at.height });
});

// ops 12-01 「在desk上右键, 主页面会跳上来」: every menu went up over the main
// window, which brought it in front of the Desk. A right-click in the Desk —
// on its own document or on a site on one of its tabs — puts the menu up
// over the Desk, and the main window stays behind it.
test("a right-click in it puts its menu up over it, and the main window stays behind", async () => {
  await openDrawn();
  await expect.poll(deskShown).toBe(true);
  // A field to right-click (a menu with something in it), and a site on a tab.
  await l.page.evaluate((src) => {
    const d = window.__desk!.document;
    const field = d.createElement("input");
    field.id = "field";
    field.style.cssText = "position:fixed;left:20px;top:20px;width:200px;height:30px";
    d.body.appendChild(field);
    const tag = d.createElement("webview");
    tag.setAttribute("src", src);
    tag.setAttribute("partition", "persist:mafold-sites");
    tag.style.cssText = "position:fixed;left:0;top:100px;width:400px;height:300px;display:flex";
    d.body.appendChild(tag);
  }, `${origins.api}/site`);
  await expect
    .poll(() => l.app.evaluate(({ webContents }) => webContents.getAllWebContents().some((w) => w.getType() === "webview" && w.getURL().endsWith("/site") && !w.isLoading())))
    .toBe(true);

  // Where each menu goes up, by window id; no real menu (nothing to dismiss under xvfb).
  const ids = await l.app.evaluate(({ BaseWindow, BrowserWindow, Menu }) => {
    const page = (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskDrawn()!;
    const desk = BrowserWindow.fromWebContents(page)!;
    const main = BaseWindow.getAllWindows().find((w) => !(w instanceof BrowserWindow))!;
    const seen: (number | null)[] = [];
    (globalThis as unknown as { __popups: (number | null)[] }).__popups = seen;
    Menu.prototype.popup = function (o?: Electron.PopupOptions) {
      seen.push(o?.window?.id ?? null);
    };
    desk.focus();
    return { desk: desk.id, main: main.id };
  });
  const popups = () => l.app.evaluate(() => (globalThis as unknown as { __popups: (number | null)[] }).__popups);
  const rightClick = (which: "desk" | "site", x: number, y: number) =>
    l.app.evaluate(
      ({ webContents }, a) => {
        const page = (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskDrawn()!;
        const w = a.which === "desk" ? page : webContents.getAllWebContents().find((c) => c.getType() === "webview" && c.hostWebContents === page)!;
        // A site's own is sealed against the page (sites.ts): the original.
        const send = Object.getPrototypeOf(w).sendInputEvent.bind(w) as Electron.WebContents["sendInputEvent"];
        const ev = { x: a.x, y: a.y, button: "right" as const, clickCount: 1 };
        send({ type: "mouseMove", x: a.x, y: a.y });
        send({ ...ev, type: "mouseDown" });
        send({ ...ev, type: "mouseUp" });
      },
      { which, x, y },
    );
  const focused = () => l.app.evaluate(({ BaseWindow }) => BaseWindow.getFocusedWindow()?.id ?? null);
  const before = await focused();

  await rightClick("desk", 60, 35);
  await expect.poll(popups).toEqual([ids.desk]);
  await rightClick("site", 40, 40);
  await expect.poll(popups).toEqual([ids.desk, ids.desk]);
  // Nothing on the way raised the main window. (xvfb has no window manager to
  // say who is in front; where something has focus, it isn't the main window.)
  const after = await focused();
  console.log("focused before / after:", before, after, "desk", ids.desk, "main", ids.main);
  expect(after).not.toBe(ids.main);
  if (before === ids.desk) expect(after).toBe(ids.desk);
});
