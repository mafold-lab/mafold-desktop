// Builds Windows' half of the window's own corners (native/windowShape.c) to
// dist/native/windowShape.node. gcc is on GitHub's Windows runners, which make
// every release; on another machine without one the app runs with Windows' own
// corners. On a runner it has to build.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist", "native", "windowShape.node");
mkdirSync(dirname(out), { recursive: true });
const args = ["-shared", "-O2", "-s", "-std=c11", "-Wall", "-Wextra", "-Werror", "-static-libgcc", join(root, "native", "windowShape.c"), "-o", out, "-luser32", "-lgdi32", "-ldwmapi", "-luxtheme", "-lole32"];
try {
  execFileSync("gcc", args, { stdio: "inherit" });
  console.log(`built ${out}`);
} catch (e) {
  if (process.env.CI) throw e;
  console.warn("no windowShape.node (gcc needed): the window keeps Windows' own corners");
}
