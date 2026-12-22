// Builds the program Chrome starts to reach the app (native/importHost.c) to
// dist/native/mafold-import-host.exe. gcc is on GitHub's Windows runners, which
// make every release: there it has to build. On another machine without one,
// bringing Chrome's sign-ins in says it failed.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist", "native", `mafold-import-host${process.platform === "win32" ? ".exe" : ""}`);
mkdirSync(dirname(out), { recursive: true });
try {
  execFileSync("gcc", ["-O2", "-s", "-std=gnu11", "-Wall", "-Wextra", "-Werror", ...(process.platform === "win32" ? ["-static"] : []), join(root, "native", "importHost.c"), "-o", out], { stdio: "inherit" });
  console.log(`built ${out}`);
} catch (e) {
  if (process.env.CI) throw e;
  console.warn("no import host (gcc needed): Chrome's sign-ins can't be brought in");
}
