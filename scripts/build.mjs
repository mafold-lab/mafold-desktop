// Bundle the main process and the preload. The preload MUST be a single file:
// a sandboxed preload can require `electron` and nothing local, so the shared
// contract is bundled into it. The main process is bundled too, so the
// packaged app carries one file instead of a dist tree.
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const common = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron", "electron-updater"],
  logLevel: "warning",
  legalComments: "none",
};

// The entry: picks the JavaScript that runs, this one or a newer `desktop.js@`
// revision (src/loader). It loads the main process beside it, never contains it.
await build({ ...common, entryPoints: ["src/loader/index.ts"], outfile: "dist/loader/index.js", external: [...common.external, "../main/index.js"] });
await build({ ...common, entryPoints: ["src/main/index.ts"], outfile: "dist/main/index.js" });
await build({ ...common, entryPoints: ["src/preload/index.ts"], outfile: "dist/preload/index.js" });
// The sites' own preload: Sign in with Mafold on a tab's mafold.com pages (siteSignIn.ts).
await build({ ...common, entryPoints: ["src/preload/site.ts"], outfile: "dist/preload/site.js" });
// The page an agent's program runs in (src/main/browserRuns/runner.ts).
await build({ ...common, entryPoints: ["src/preload/runner.ts"], outfile: "dist/preload/runner.js" });

// `--js`: the JavaScript alone, for a `desktop.js@` revision (scripts/pack-js.mjs).
if (process.argv.includes("--js")) process.exit(0);

// The window's own corners (windowCorners.ts), and what a computer run needs of
// macOS (computerRuns/hands.ts).
if (process.platform === "win32") await import("./build-window-shape.mjs");
if (process.platform === "darwin") {
  const here = dirname(fileURLToPath(import.meta.url));
  execFileSync("bash", [join(here, "build-window-cut.sh")], { stdio: "inherit" });
  execFileSync("bash", [join(here, "build-hands.sh")], { stdio: "inherit" });
}
