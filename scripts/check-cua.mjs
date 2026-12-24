// The signed app's own driver starts as computer runs start it (embedded, on a
// socket: src/main/computerRuns/driver.ts) and answers a call.
//   node scripts/check-cua.mjs <Mafold.app | cua-driver>…   (the one for this machine)
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const given = process.argv.slice(2);
const exe = given.map((p) => (p.endsWith(".app") ? join(p, "Contents/Resources/resources/bin", `${process.platform}-${process.arch}`, "cua-driver") : p)).find((p) => existsSync(p));
if (!exe) throw new Error(`no driver for ${process.platform}-${process.arch} in ${given.join(", ")}`);
const dir = mkdtempSync(join(tmpdir(), "cu-"));
const socket = join(dir, "d.sock");
const child = spawn(exe, ["serve", "--embedded", "--parent-liveness-stdio", "--no-permissions-gate", "--no-automation-prompts", "--permission-mode", "standard", "--host-bundle-id", "com.mafold.desktop", "--socket", socket], {
  stdio: ["pipe", "inherit", "inherit"],
  env: { ...process.env, CUA_DRIVER_EMBEDDED: "1", CUA_DRIVER_RS_HOME: dir, CUA_DRIVER_RS_TELEMETRY_ENABLED: "false", CUA_TELEMETRY_ENABLED: "false", CUA_DRIVER_RS_UPDATE_CHECK: "false" },
});
let gone = null;
child.on("exit", (code, signal) => (gone = signal ?? code));
for (let i = 0; i < 300 && !existsSync(socket) && gone === null; i++) await new Promise((r) => setTimeout(r, 50));
if (!existsSync(socket)) throw new Error(`the driver didn't start (${gone ?? "15 s"})`);

const ask = (name, args = {}) =>
  new Promise((resolve, reject) => {
    const s = connect(socket);
    let buf = "";
    s.setTimeout(20_000, () => reject(new Error(`${name}: no answer`)));
    s.on("error", reject);
    s.on("connect", () => s.write(`${JSON.stringify({ method: "call", name, args: { ...args, session: "check" } })}\n`));
    s.on("data", (d) => {
      buf += d;
      if (!buf.includes("\n")) return;
      s.destroy();
      resolve(JSON.parse(buf.slice(0, buf.indexOf("\n"))));
    });
  });
for (const name of ["check_permissions", "list_apps", "list_windows"]) {
  const a = await ask(name);
  if (a.ok !== true || a.result?.isError || !a.result?.structuredContent) throw new Error(`${name}: ${JSON.stringify(a).slice(0, 400)}`);
}
child.stdin.end();
for (let i = 0; i < 100 && gone === null; i++) await new Promise((r) => setTimeout(r, 50));
if (gone === null) {
  child.kill("SIGKILL");
  throw new Error("the driver outlived its parent's pipe");
}
console.log("✓ the driver starts embedded, answers, and goes with its parent");
