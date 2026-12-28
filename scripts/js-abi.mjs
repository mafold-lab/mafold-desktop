// Which binaries can run a `desktop.js@` revision: js-abi.json's `abi`, baked
// into every binary and signed into every revision. The number is the contract;
// the hash beside it notices that nobody moved it (mafold-rn/native-abi.json,
// the same arrangement).
//
//   node scripts/js-abi.mjs           is the hash the tree's? (test, release)
//   node scripts/js-abi.mjs --write   after bumping `abi` — `git add` first
//
// Hashed: what the binary has and a revision doesn't bring — our native code,
// the loader, the icons, how it is packaged and signed, and the versions of
// Electron and electron-updater. Files count as git's blobs, so a checkout with
// Windows line endings hashes the same.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILE = join(ROOT, "js-abi.json");
const PATHS = ["native", "src/loader", "resources", "build", "share-extension", "electron-builder.yml", "scripts/embed-share-extension.cjs"];
const PACKAGES = ["electron", "electron-updater"];

const listed = execFileSync("git", ["-c", "core.quotepath=false", "ls-files", "-s", "--", ...PATHS], { cwd: ROOT, encoding: "utf8" });
// `<mode> <blob> <stage>\t<path>`: the blob and the path.
const files = listed.split("\n").filter(Boolean).map((l) => l.replace(/^\d+ (\w+) \d+\t/, "$1 ")).sort();
if (!files.some((l) => l.endsWith(" src/loader/index.ts"))) throw new Error("js-abi: git lists no loader here");
const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8")).packages;
const versions = PACKAGES.map((p) => `${p}@${lock[`node_modules/${p}`].version}`);
const hash = createHash("sha256").update([...files, ...versions].join("\n")).digest("hex");

const said = JSON.parse(readFileSync(FILE, "utf8"));
if (process.argv.includes("--write")) {
  writeFileSync(FILE, `${JSON.stringify({ ...said, hash }, null, 2)}\n`);
  console.log(`js-abi.json: abi ${said.abi}, ${hash}`);
} else if (said.hash !== hash) {
  console.error("What a desktop.js@ revision finds in the binary changed, and js-abi.json did not.");
  console.error("Could the last released app run this JavaScript on what it has? If not, add 1 to `abi`. Then: node scripts/js-abi.mjs --write");
  process.exit(1);
} else console.log(`js-abi ${said.abi} ✓`);
