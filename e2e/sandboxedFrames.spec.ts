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

/** The renderers alive now, by pid. */
const renderers = () => l.app.evaluate(({ app }) => app.getAppMetrics().filter((m) => m.type === "Tab").map((m) => m.pid));

test("a sandboxed frame has a renderer of its own, and it ends with the frame", async () => {
  const before = new Set(await renderers());
  // The way HtmlFrame mounts a card: srcdoc, scripts, no same-origin.
  await l.page.evaluate(() => {
    for (const id of ["sb1", "sb2", "sb3"]) {
      const f = document.createElement("iframe");
      f.id = id;
      f.sandbox.add("allow-scripts");
      f.srcdoc = `<script>window.kept = new Array(1e5).fill("${id}")</script>${id}`;
      document.body.append(f);
    }
  });
  await expect.poll(async () => (await renderers()).filter((p) => !before.has(p)).length, { timeout: 15_000 }).toBe(3);
  const three = (await renderers()).filter((p) => !before.has(p));

  await l.page.evaluate(() => {
    document.getElementById("sb1")!.remove();
    document.getElementById("sb2")!.remove();
  });
  await expect
    .poll(
      async () => {
        const alive = new Set(await renderers());
        return three.filter((p) => alive.has(p)).length;
      },
      { timeout: 15_000 },
    )
    .toBe(1);
});
