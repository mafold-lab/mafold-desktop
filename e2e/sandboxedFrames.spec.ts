// Each sandboxed frame of the page runs in a renderer of its own, which ends
// with its frame (main/index.ts, `IsolateSandboxedIframes` per-document).
// Chromium's default kept every sandboxed frame of a site in one process that
// outlived them all and kept what they grew to: tplog 11-30, a closed html
// deck's 6.8 GB.
//
// Launched in the tray (`--hidden`): nothing here needs the window in front.

import { expect, test } from "@playwright/test";

import { launch, startOrigins, type Launched, type Origins } from "./fixtures";

const HIDDEN_ARG = "--hidden"; // autostart.ts (which imports electron: not loadable here)

let origins: Origins;
let l: Launched;

test.beforeAll(async () => {
  origins = await startOrigins();
});
test.afterAll(async () => {
  await origins.close();
});
test.beforeEach(async () => {
  l = await launch(origins.web, origins.api, {}, [HIDDEN_ARG]);
  await l.page.waitForSelector("#h");
});
test.afterEach(async () => {
  await l.app.close();
});

/** The processes alive now, by pid. */
const alive = () => l.app.evaluate(({ app }) => app.getAppMetrics().map((m) => m.pid));

/** The renderer each of the page's frames named `sb…` runs in, by name, and the
 *  page's own. By the frames, not by counting new renderers: Chromium may start
 *  a spare renderer of its own at any moment (macOS CI, 12-02: 4 new for 3). */
const framePids = () =>
  l.app.evaluate(({ webContents }) => {
    const sb: Record<string, number> = {};
    let page = 0;
    for (const w of webContents.getAllWebContents()) {
      const named = w.mainFrame.framesInSubtree.filter((f) => /^sb\d$/.test(f.name));
      if (!named.length) continue;
      page = w.mainFrame.osProcessId;
      for (const f of named) sb[f.name] = f.osProcessId;
    }
    return { page, sb };
  });

test("a sandboxed frame has a renderer of its own, and it ends with the frame", async () => {
  // The way HtmlFrame mounts a card: srcdoc, scripts, no same-origin.
  await l.page.evaluate(() => {
    for (const id of ["sb1", "sb2", "sb3"]) {
      const f = document.createElement("iframe");
      f.id = id;
      f.name = id;
      f.sandbox.add("allow-scripts");
      f.srcdoc = `<script>window.kept = new Array(1e5).fill("${id}")</script>${id}`;
      document.body.append(f);
    }
  });
  // Three frames, three renderers, none of them the page's.
  await expect
    .poll(
      async () => {
        const { page, sb } = await framePids();
        const pids = Object.values(sb);
        return pids.length === 3 && new Set(pids).size === 3 && !pids.includes(page) && !pids.includes(0);
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  const { sb } = await framePids();

  await l.page.evaluate(() => {
    document.getElementById("sb1")!.remove();
    document.getElementById("sb2")!.remove();
  });
  // Theirs end with them; the one left keeps its own.
  await expect
    .poll(
      async () => {
        const now = new Set(await alive());
        return [sb.sb1, sb.sb2, sb.sb3].map((p) => now.has(p));
      },
      { timeout: 15_000 },
    )
    .toEqual([false, false, true]);
});
