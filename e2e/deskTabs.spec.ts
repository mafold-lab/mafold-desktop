// Tabs carried between windows (`desk-tabs`, deskWindow.ts, deskDrag.ts), in
// the real shell: the main page opens more Desks than the kept one, where a
// tab was dropped, up at once; it names the one it means; closing one ends
// it; the drag layer opens out of sight, comes up over the pointer's display
// without taking the keyboard, and goes; and `deskPointer` says which window
// a pointer event's screenX / screenY are over, and where in its page — the
// main page zoomed too. The fixture page plays the web app.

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

interface Pointer {
  over: string | null;
  x: number;
  y: number;
  lx: number;
  ly: number;
  sx: number;
  sy: number;
}
declare const mafoldHost: {
  caps: string[];
  deskControl?(action: string, frame?: string): void;
  deskDrag?(action: string): void;
  deskPointer?(x: number, y: number): Promise<Pointer | null>;
  on(name: string, cb: (payload: never) => void): () => void;
};
declare const window: Window & { __desks: Record<string, Window | null>; __events: unknown[]; __gone: string[]; __layer: Window | null; __moves: { sx: number; sy: number; cx: number; cy: number }[] };

const D1 = "mafold-desk:1";
const D2 = "mafold-desk:2";

type Hooks = {
  frame(): { page: { x: number; y: number; width: number; height: number } };
  deskFrames(): string[];
  deskDrawnOf(frame: string): Electron.WebContents | null;
  deskDragPage(): Electron.WebContents | null;
  deskDragShown(): boolean;
  page(): Electron.WebContents;
};
const frames = () => l.app.evaluate(() => (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskFrames());
const layerShown = () => l.app.evaluate(() => (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskDragShown());
const deskWindow = (frame: string) =>
  l.app.evaluate(({ BrowserWindow }, frame) => {
    const page = (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskDrawnOf(frame);
    const w = page ? BrowserWindow.fromWebContents(page) : null;
    return w ? { ...w.getBounds(), content: w.getContentBounds(), visible: w.isVisible(), id: w.id, zoom: page!.getZoomFactor() } : null;
  }, frame);
const layerWindow = () =>
  l.app.evaluate(({ BrowserWindow, screen }) => {
    const page = (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskDragPage();
    const w = page ? BrowserWindow.fromWebContents(page) : null;
    return w
      ? { ...w.getBounds(), visible: w.isVisible(), focusable: w.isFocusable(), top: w.isAlwaysOnTop(), id: w.id, display: screen.getPrimaryDisplay().bounds, url: page!.getURL() }
      : null;
  });
/** The main window's page on the screen, in points (a view in the window, window.ts). */
const mainPage = () =>
  l.app.evaluate(({ BaseWindow, BrowserWindow }) => {
    const main = BaseWindow.getAllWindows().find((w) => !(w instanceof BrowserWindow))!;
    const hooks = (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest;
    // On macOS the phone layout's title bar is above its page.
    const c = main.getContentBounds();
    const at = hooks.frame().page;
    return { x: c.x + at.x, y: c.y + at.y, width: at.width, height: at.height, id: main.id, zoom: hooks.page().getZoomFactor() };
  });
const focused = () => l.app.evaluate(({ BaseWindow }) => BaseWindow.getFocusedWindow()?.id ?? null);
const pointer = (x: number, y: number) => l.page.evaluate(([x, y]) => mafoldHost.deskPointer!(x, y), [x, y] as const);

/** The page opens another Desk where a tab was dropped, as the web app does,
 *  and writes in it. */
const openDesk = (frame: string, features: string) =>
  l.page.evaluate(
    ([frame, features]) => {
      window.__desks ??= {};
      window.__gone ??= [];
      const w = window.open("about:blank", frame, features);
      window.__desks[frame] = w;
      if (!w) return null;
      w.document.title = "Desk";
      const h = w.document.createElement("h1");
      h.id = "desk";
      h.textContent = frame;
      w.document.body.appendChild(h);
      w.addEventListener("pagehide", () => window.__gone.push(frame));
      return w.document.getElementById("desk")?.textContent ?? null;
    },
    [frame, features] as const,
  );

test("the shell offers it", async () => {
  expect(await l.page.evaluate(() => mafoldHost.caps.includes("desk-tabs"))).toBe(true);
  expect(await l.page.evaluate(() => [typeof mafoldHost.deskDrag, typeof mafoldHost.deskPointer])).toEqual(["function", "function"]);
});

test("another Desk opens where the tab was dropped, up at once; closed, it ends", async () => {
  // Small enough to sit where it was dropped on any display (macOS runners'
  // are 1024×768, and a Desk is kept wholly on one).
  expect(await openDesk(D1, "left=180,top=140,width=500,height=400")).toBe(D1);
  await expect.poll(frames).toEqual([D1]);
  const b = await deskWindow(D1);
  console.log("desk 1 at", JSON.stringify(b));
  expect(b?.visible).toBe(true);
  // No window manager under xvfb to move it: about there.
  expect(Math.abs(b!.x - 180)).toBeLessThanOrEqual(40);
  expect(Math.abs(b!.y - 140)).toBeLessThanOrEqual(40);
  // The main page's own: what it wrote is there, from its side.
  expect(await l.page.evaluate((f) => window.__desks[f]?.document.getElementById("desk")?.textContent, D1)).toBe(D1);

  // A second, and the kept one beside them, each its own window.
  await openDesk(D2, "left=400,top=200,width=600,height=500");
  await l.page.evaluate(() => {
    window.__desks["mafold-desk"] = window.open("about:blank", "mafold-desk");
  });
  await expect.poll(async () => (await frames()).sort()).toEqual(["mafold-desk", D1, D2]);
  const b2 = await deskWindow(D2);
  expect({ width: b2?.width, height: b2?.height }).toEqual({ width: 600, height: 500 });
  // The kept one is still made out of sight.
  expect((await deskWindow("mafold-desk"))?.visible).toBe(false);

  // One under each name: another open of desk 1 makes nothing new.
  await l.page.evaluate((f) => window.open("about:blank", f), D1);
  await new Promise((r) => setTimeout(r, 300));
  expect((await frames()).length).toBe(3);
  // Past MAX_DESKS, a name that isn't a Desk's: an ordinary window rule, and
  // never a Desk.
  await l.page.evaluate(() => window.open("about:blank", "mafold-desk:24"));
  await new Promise((r) => setTimeout(r, 300));
  expect((await frames()).length).toBe(3);

  // The page names the one it means: desk 1 ends, the others stand.
  await l.page.evaluate((f) => mafoldHost.deskControl?.("close", f), D1);
  await expect.poll(async () => (await frames()).sort()).toEqual(["mafold-desk", D2]);
  await expect.poll(() => l.page.evaluate((f) => window.__desks[f]?.closed, D1)).toBe(true);
  expect(await l.page.evaluate(() => window.__gone)).toContain(D1);
  // Its close button (⌘W, Alt+F4): it ends too — only the kept one is put away.
  await l.app.evaluate(({ BrowserWindow }, f) => {
    const page = (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskDrawnOf(f);
    BrowserWindow.fromWebContents(page!)!.close();
  }, D2);
  await expect.poll(frames).toEqual(["mafold-desk"]);
  // A frame left out is the kept one, as before desk-tabs.
  await l.page.evaluate(() => mafoldHost.deskControl?.("show"));
  await expect.poll(async () => (await deskWindow("mafold-desk"))?.visible).toBe(true);
  // A name that isn't a Desk's does nothing.
  await l.page.evaluate(() => mafoldHost.deskControl?.("close", "mafold-desk-drag"));
  await new Promise((r) => setTimeout(r, 300));
  expect(await frames()).toEqual(["mafold-desk"]);
});

test("they go when the main page reloads", async () => {
  await openDesk(D1, "left=100,top=100");
  await l.page.evaluate(() => {
    window.__layer = window.open("about:blank", "mafold-desk-drag");
  });
  await expect.poll(frames).toEqual([D1]);
  await expect.poll(async () => !!(await layerWindow())).toBe(true);
  await l.page.reload();
  await l.page.waitForSelector("#h");
  await expect.poll(frames).toEqual([]);
  await expect.poll(async () => !!(await layerWindow())).toBe(false);
});

test("the drag layer opens out of sight, comes up over the display without the keyboard, and goes", async () => {
  // Before it is open there is nothing to say.
  expect(await pointer(10, 10)).toBeNull();
  // Only blank.
  await l.page.evaluate(() => window.open("https://example.com/", "mafold-desk-drag"));
  await new Promise((r) => setTimeout(r, 300));
  expect(await layerWindow()).toBeNull();
  await l.page.evaluate(() => {
    window.__layer = window.open("about:blank", "mafold-desk-drag");
    const d = window.__layer!.document;
    d.body.style.cssText = "margin:0;background:transparent";
    const tab = d.createElement("div");
    tab.id = "tab";
    tab.textContent = "a tab";
    tab.style.cssText = "position:fixed;left:40px;top:40px;width:200px;height:32px;background:#fff";
    d.body.appendChild(tab);
  });
  await expect.poll(async () => !!(await layerWindow())).toBe(true);
  const made = await layerWindow();
  expect(made).toMatchObject({ visible: false, focusable: false, top: true, url: "about:blank" });

  const before = await focused();
  await l.page.evaluate(() => mafoldHost.deskDrag?.("show"));
  await expect.poll(layerShown).toBe(true);
  const up = await layerWindow();
  console.log("layer up:", JSON.stringify(up), "focused before / after:", before, await focused());
  // Over the whole display the pointer is on (xvfb: the one).
  expect({ x: up!.x, y: up!.y, width: up!.width, height: up!.height }).toEqual(up!.display);
  // The keyboard stayed where it was.
  expect(await focused()).toBe(before);
  expect(await focused()).not.toBe(up!.id);
  // The page's own document, in it.
  expect(await l.page.evaluate(() => window.__layer?.document.getElementById("tab")?.textContent)).toBe("a tab");
  // One at most.
  await l.page.evaluate(() => window.open("about:blank", "mafold-desk-drag"));
  await new Promise((r) => setTimeout(r, 300));
  expect(await l.page.evaluate(() => window.__layer?.closed)).toBe(false);

  await l.page.evaluate(() => mafoldHost.deskDrag?.("hide"));
  await expect.poll(layerShown).toBe(false);
  expect(await layerWindow()).toMatchObject({ visible: false });
});

test("deskPointer says which window is under the pointer, and where in its page", async () => {
  await l.page.evaluate(() => {
    window.__layer = window.open("about:blank", "mafold-desk-drag");
  });
  await expect.poll(async () => !!(await layerWindow())).toBe(true);
  const main = await mainPage();
  console.log("main page at", JSON.stringify(main));
  // Desk 1 against the display's right edge, at its least: clear of the main
  // window where there is room (xvfb), over its right side where there isn't
  // (a macOS runner's 1024×768, which the main window spans).
  const area = await l.app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
  await openDesk(D1, `left=${area.x + area.width - 400},top=${main.y},width=390,height=480`);
  await expect.poll(frames).toEqual([D1]);
  const d1 = (await deskWindow(D1))!;
  console.log("desk 1 at", JSON.stringify(d1));

  // Zoom 1: CSS px are points.
  const overMain = await pointer(main.x + 100, main.y + 50);
  expect(overMain).toMatchObject({ over: "main", x: 100, y: 50, sx: main.x + 100, sy: main.y + 50 });
  const overDesk = await pointer(d1.content.x + 30, d1.content.y + 20);
  expect(overDesk).toMatchObject({ over: D1, x: 30, y: 20 });
  // A point on the display over neither: left of the main window, below it
  // (on macOS that is the Dock's strip, off the work area the main window
  // fills), or right of Desk 1.
  const display = await l.app.evaluate(({ screen }) => screen.getPrimaryDisplay().bounds);
  const inside = (p: { x: number; y: number }, r: { x: number; y: number; width: number; height: number }) =>
    p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;
  const clear = [
    { x: main.x - 5, y: main.y + 50 },
    { x: main.x + 100, y: main.y + main.height + 5 },
    { x: d1.content.x + d1.content.width + 5, y: main.y + 50 },
  ].find((p) => inside(p, display) && !inside(p, main) && !inside(p, d1))!;
  const nowhere = await pointer(clear.x, clear.y);
  expect(nowhere?.over).toBeNull();
  // In the drag layer, relative to the display it would lie over.
  const layer = await layerWindow();
  expect(overMain!.lx).toBeCloseTo(main.x + 100 - layer!.display.x, 5);

  // Where windows overlap, the one used last: desk 1 moved over the main
  // window and brought to the front, then the main window.
  await l.app.evaluate(({ BrowserWindow }, a) => {
    const page = (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskDrawnOf(a.f)!;
    const w = BrowserWindow.fromWebContents(page)!;
    w.setBounds({ x: a.x, y: a.y, width: 500, height: 400 });
    w.focus();
  }, { f: D1, x: main.x + 200, y: main.y + 100 });
  await new Promise((r) => setTimeout(r, 300));
  const d1b = (await deskWindow(D1))!;
  const inBoth = { x: d1b.content.x + 50, y: d1b.content.y + 50 };
  expect((await pointer(inBoth.x, inBoth.y))?.over).toBe(D1);
  await l.app.evaluate(({ BaseWindow, BrowserWindow }) => {
    BaseWindow.getAllWindows().find((w) => !(w instanceof BrowserWindow))!.focus();
  });
  await new Promise((r) => setTimeout(r, 300));
  expect((await pointer(inBoth.x, inBoth.y))?.over).toBe("main");
  // Put away, a Desk is under nothing.
  await l.page.evaluate((f) => mafoldHost.deskControl?.("hide", f), D1);
  await expect.poll(async () => (await deskWindow(D1))?.visible).toBe(false);
  expect((await pointer(inBoth.x, inBoth.y))?.over).toBe("main");
});

// Chromium hands a page's pointer events their screenX / screenY in the
// screen's points, whatever the page's zoom — as `window.screenX` and
// `screen.width` (deskPointerPlan.ts). A mouse move through the input path a
// person's takes, with the screen point the system would give it
// (sendInputEvent has none of its own), at zoom 1 and 1.5: deskPointer of the
// event's screenX / screenY lands where its clientX / clientY say, in CSS px,
// and sx / sy are that screen point.
test("at the main page's zoom, a real pointer event's screen point lands where the event was", async () => {
  await l.page.evaluate(() => {
    window.__layer = window.open("about:blank", "mafold-desk-drag");
    window.__moves = [];
    addEventListener("pointermove", (e) => window.__moves.push({ sx: e.screenX, sy: e.screenY, cx: e.clientX, cy: e.clientY }));
  });
  await expect.poll(async () => !!(await layerWindow())).toBe(true);
  for (const zoom of [1, 1.5]) {
    await l.app.evaluate((_e, zoom) => (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.page().setZoomFactor(zoom), zoom);
    await expect.poll(() => l.page.evaluate(() => devicePixelRatio)).toBeCloseTo(zoom, 2);
    await l.page.evaluate(() => {
      window.__moves = [];
    });
    const main = await mainPage();
    // 300, 200 points into the page; on the screen, that plus where the page is.
    const at = { x: 300, y: 200, globalX: main.x + 300, globalY: main.y + 200 };
    await l.app.evaluate((_e, at) => {
      const page = (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.page();
      page.sendInputEvent({ type: "mouseMove", x: at.x - 1, y: at.y - 1, globalX: at.globalX - 1, globalY: at.globalY - 1 });
      page.sendInputEvent({ type: "mouseMove", ...at });
    }, at);
    await expect.poll(() => l.page.evaluate(() => window.__moves.length)).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 200));
    const m = await l.page.evaluate(() => window.__moves.at(-1)!);
    const own = await l.page.evaluate(() => ({ screenX, screenY, width: screen.width, dpr: devicePixelRatio }));
    const p = (await pointer(m.sx, m.sy))!;
    console.log(`zoom ${zoom}: sent`, JSON.stringify(at), "event", JSON.stringify(m), "window/screen", JSON.stringify(own), "deskPointer", JSON.stringify(p));
    // The event's screen point is the screen's, not scaled by the zoom; its
    // place in the page is.
    expect(m.sx).toBeCloseTo(at.globalX, 0);
    expect(own.screenX).toBe(main.x);
    expect(m.cx).toBeCloseTo(at.x / zoom, 0);
    expect(p.over).toBe("main");
    expect(Math.abs(p.x - m.cx)).toBeLessThanOrEqual(1);
    expect(Math.abs(p.y - m.cy)).toBeLessThanOrEqual(1);
    expect(Math.abs(p.sx - at.globalX)).toBeLessThanOrEqual(1);
    expect(Math.abs(p.sy - at.globalY)).toBeLessThanOrEqual(1);
  }
});

test("each Desk's full screen and its sites' shortcuts reach the main page, by frame", async () => {
  await l.page.evaluate(() => {
    window.__events = [];
    mafoldHost.on("desk-event", ((e: unknown) => window.__events.push(e)) as never);
  });
  await openDesk(D1, "left=100,top=100");
  await expect.poll(frames).toEqual([D1]);
  // A site on a tab of desk 1, and ctrl+W pressed on it.
  await l.page.evaluate(
    ([f, src]) => {
      const d = window.__desks[f]!.document;
      const tag = d.createElement("webview");
      tag.setAttribute("src", src);
      tag.setAttribute("partition", "persist:mafold-sites");
      tag.style.cssText = "position:fixed;left:0;top:0;width:400px;height:300px;display:flex";
      d.body.appendChild(tag);
    },
    [D1, `${origins.api}/site`] as const,
  );
  await expect
    .poll(() => l.app.evaluate(({ webContents }) => webContents.getAllWebContents().some((w) => w.getType() === "webview" && w.getURL().endsWith("/site") && !w.isLoading())))
    .toBe(true);
  await l.app.evaluate(({ webContents }, f) => {
    const host = (globalThis as unknown as { __mafoldTest: Hooks }).__mafoldTest.deskDrawnOf(f)!;
    const w = webContents.getAllWebContents().find((c) => c.getType() === "webview" && c.hostWebContents === host)!;
    const send = Object.getPrototypeOf(w).sendInputEvent.bind(w) as Electron.WebContents["sendInputEvent"];
    w.focus();
    const mod = process.platform === "darwin" ? "meta" : "control";
    send({ type: "keyDown", keyCode: "W", modifiers: [mod] });
    send({ type: "keyUp", keyCode: "W", modifiers: [mod] });
  }, D1);
  await expect.poll(() => l.page.evaluate(() => window.__events)).toContainEqual({ frame: D1, command: "close-tab" });

  // Full screen: a window manager's business on Linux; xvfb has none, so it
  // is only looked for where it happens.
  await l.page.evaluate((f) => mafoldHost.deskControl?.("fullscreen", f), D1);
  const full = await expect
    .poll(() => l.page.evaluate(() => window.__events), { timeout: 3000 })
    .toContainEqual({ frame: D1, state: "fullscreen" })
    .then(() => true)
    .catch(() => false);
  console.log("desk 1 full screen told:", full, JSON.stringify(await l.page.evaluate(() => window.__events)));
  if (process.platform !== "linux") expect(full).toBe(true);
});
