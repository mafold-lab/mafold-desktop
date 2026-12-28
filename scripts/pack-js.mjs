// Pack and sign what `scripts/build.mjs --js` built as one `desktop.js@<n>`
// file (src/loader/bundle.ts says what it is).
//
//   OTA_SIGNING_KEY=<pem> node scripts/pack-js.mjs <n> <out file>
//
// Prints {rev, abi, built_for, size, sha256}. MAFOLD_DESKTOP_TEST_JS_KEY (e2e):
// the public half to check against instead of the one in the binaries.
import { createHash, sign } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const [revArg, out] = process.argv.slice(2);
const rev = Number(revArg);
if (!Number.isSafeInteger(rev) || rev < 1 || !out) throw new Error("usage: pack-js.mjs <n> <out file>");
const key = process.env.OTA_SIGNING_KEY;
if (!key) throw new Error("OTA_SIGNING_KEY is not set");
const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const { abi } = JSON.parse(readFileSync(join(ROOT, "js-abi.json"), "utf8"));

const files = {};
for (const dir of ["dist/main", "dist/preload", "static"]) {
  for (const f of readdirSync(join(ROOT, dir)).sort()) files[`${dir}/${f}`] = readFileSync(join(ROOT, dir, f), "utf8");
}

// The binaries' own reader, for the message signed and to read it all back.
const reader = join(mkdtempSync(join(tmpdir(), "mafold-js-")), "bundle.cjs");
await build({ entryPoints: [join(ROOT, "src/loader/bundle.ts")], bundle: true, platform: "node", format: "cjs", outfile: reader, logLevel: "warning" });
const { openBundle, signedMessage } = (await import(pathToFileURL(reader).href)).default;

const body = Buffer.from(JSON.stringify({ files }));
const sig = sign("sha256", signedMessage(abi, rev, version, body), key).toString("base64");
const raw = Buffer.concat([body, Buffer.from(`\n//# mafold-ota v1 built_for=${version} sig=${sig}\n`)]);
openBundle(raw, { abi, rev, binary: version, key: process.env.MAFOLD_DESKTOP_TEST_JS_KEY || undefined });
writeFileSync(out, raw);
console.log(JSON.stringify({ rev, abi, built_for: version, size: raw.length, sha256: createHash("sha256").update(raw).digest("hex") }));
