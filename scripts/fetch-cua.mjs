// Fetch the driver agents' computer runs work through (src/main/computerRuns/:
// Cua Driver, MIT, https://github.com/trycua/cua, with our patches in cua/,
// built by .github/workflows/cua-driver.yml) into bin/darwin-<arch>/, at
// exactly the version and checksums pinned in cua.lock.json — as fetch-cli.mjs
// does the mafold cli. Its socket's words are its own and may change with a
// version: raise the pin only with test/computerRuns.spec.ts and a run on a Mac.
//
//   node scripts/fetch-cua.mjs --mac [--check]
//
// Only the program is taken out of its app bundle. electron-builder signs it
// with the app's identity (unlike the cli, it has no name of its own in the
// Mac's privacy lists: it runs as Mafold's child, on Mafold's permissions).
// Windows gets one later. --check runs it on this machine.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const lock = JSON.parse(readFileSync(join(root, "cua.lock.json"), "utf8"));
/** release asset → dir under bin/ (`process.arch`'s names) */
const TARGETS = { "darwin-arm64": "darwin-arm64", "darwin-x86_64": "darwin-x64" };

const args = new Set(process.argv.slice(2));
if (!args.has("--mac")) {
  console.error("usage: fetch-cua.mjs --mac [--check]");
  process.exit(2);
}

for (const [target, dir] of Object.entries(TARGETS)) {
  const name = `cua-driver-rs-${lock.version}-${target}-cli`;
  const url = `https://github.com/${lock.repo}/releases/download/${lock.tag}/${name}.tar.gz`;
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const got = createHash("sha256").update(bytes).digest("hex");
  if (got !== lock.sha256[target]) throw new Error(`${target}: sha256 ${got} does not match cua.lock.json ${lock.sha256[target]}`);
  const tmp = mkdtempSync(join(tmpdir(), "cua-"));
  const out = join(root, "bin", dir);
  mkdirSync(out, { recursive: true });
  try {
    writeFileSync(join(tmp, "a.tar.gz"), bytes);
    execFileSync("tar", ["xzf", "a.tar.gz"], { cwd: tmp });
    copyFileSync(join(tmp, name, "CuaDriver.app/Contents/MacOS/cua-driver"), join(out, "cua-driver"));
    chmodSync(join(out, "cua-driver"), 0o755);
    // Its signature is its bundle's: taken out, macOS kills it as it starts
    // (desktop@0.1.51's first build). Signed for this machine until the app's is.
    if (process.platform === "darwin") execFileSync("codesign", ["--force", "--sign", "-", join(out, "cua-driver")]);
    // Its licence, and those of what it is made of, go with it.
    copyFileSync(join(tmp, name, "LICENSE"), join(out, "cua-driver.LICENSE.txt"));
    copyFileSync(join(tmp, name, "THIRD_PARTY_NOTICES.md"), join(out, "cua-driver.NOTICES.md"));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`✓ cua-driver ${lock.version} ${target} → bin/${dir}/cua-driver`);
}

if (args.has("--check")) {
  const out = execFileSync(join(root, "bin", `${process.platform}-${process.arch}`, "cua-driver"), ["--version"], { encoding: "utf8", timeout: 60_000 });
  // Our own builds (…-mafold.<n>) say upstream's version.
  if (!out.includes(lock.version.replace(/-mafold\.\d+$/, ""))) throw new Error(`cua-driver says it is ${out.trim()}, not ${lock.version}`);
  console.log(`✓ cua-driver ${lock.version} runs here`);
}
