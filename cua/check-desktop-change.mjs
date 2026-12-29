// The driver leaves the person where they swiped to, and still puts their app
// back when the agent's app comes forward by itself. On a Mac nobody sits at:
// it swipes and adds a desktop.
//   node check-desktop-change.mjs <cua-driver> <rig> [report]   ("report": say, don't fail)
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const [exe, rigExe, mode] = process.argv.slice(2);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const rig = spawn(rigExe, ["serve"], { stdio: ["pipe", "pipe", "inherit"] });
const seen = [];
let answer = null;
createInterface({ input: rig.stdout }).on("line", (l) => { const o = JSON.parse(l); if (o.reply) answer?.(o); else seen.push(o); });
const ask = (c) => new Promise((r) => { answer = r; rig.stdin.write(c + "\n"); });
const last = () => seen[seen.length - 1];
const apps = [];
const app = async (name, x) => {
  const p = spawn(rigExe, ["app", name, String(x)], { stdio: ["ignore", "pipe", "ignore"] });
  p.keys = ""; p.stdout.on("data", (d) => (p.keys += d)); apps.push(p); await wait(2000); return p;
};

const dir = mkdtempSync(join(tmpdir(), "cu-")), socket = join(dir, "d.sock");
const driver = spawn(exe, ["serve", "--embedded", "--parent-liveness-stdio", "--no-permissions-gate", "--no-automation-prompts", "--permission-mode", "standard", "--host-bundle-id", "com.mafold.desktop", "--socket", socket], { stdio: ["pipe", "ignore", "ignore"], env: { ...process.env, CUA_DRIVER_EMBEDDED: "1", CUA_DRIVER_RS_HOME: dir, CUA_DRIVER_RS_TELEMETRY_ENABLED: "false", CUA_TELEMETRY_ENABLED: "false", CUA_DRIVER_RS_UPDATE_CHECK: "false" } });
for (let i = 0; i < 300 && !existsSync(socket); i++) await wait(50);
const call = (name, args) => new Promise((resolve) => {
  const s = connect(socket); let buf = "";
  s.setTimeout(15000, () => { s.destroy(); resolve({ error: "no answer" }); });
  s.on("error", (e) => resolve({ error: e.message }));
  s.on("connect", () => s.write(JSON.stringify({ method: "call", name, args: { ...args, session: "check" } }) + "\n"));
  s.on("data", (d) => { buf += d; if (buf.includes("\n")) { s.destroy(); resolve(JSON.parse(buf)); } });
});
const press = (p, key) => call("press_key", { pid: p.pid, key });

const added = await ask("adddesk"); console.log(JSON.stringify(added));
const [one, two] = added.after;
const names = () => Object.fromEntries(apps.map((p) => [p.pid, p.spawnargs[2]]));
const agents = await app("agent", 560); // the agent's app, on desktop 1
const mine = await app("mine", 60);
await ask("swipe right"); await wait(1500);
const other = await app("other", 60); // on desktop 2
console.log("windows on", JSON.stringify(await ask(`windows ${other.pid}`)), "now", JSON.stringify(last()));
await ask("swipe left"); await wait(1500);
console.log(`desktops ${one} ${two}; apps`, JSON.stringify(names()), "now", JSON.stringify(last()));
const story = (from) => seen.slice(from).map((o) => `${o.t - t0}ms ${o.space === one ? "desk1" : o.space === two ? "desk2" : o.space}/${names()[o.front] ?? o.front}`).join(" → ");
let t0 = 0;
const bad = [];

// 1. The person swipes while the agent presses a key again and again.
let working = true;
const work = (async () => { while (working) { await press(agents, "j"); await wait(300); } })();
await wait(1500);
let pulled = 0;
for (let i = 0; i < 8; i++) {
  const right = i % 2 === 0, from = seen.length; t0 = Date.now(); t0 = (await ask(`swipe ${right ? "right" : "left"}`)).t;
  await wait(3200);
  const want = right ? two : one, moved = seen.slice(from), got = moved.findIndex((o) => o.space === want);
  const back = got < 0 || moved.slice(got).some((o) => o.space !== want) || last().front !== (right ? other : mine).pid;
  if (back) pulled++;
  console.log(`swipe ${right ? "right" : "left"} ${i + 1}: ${back ? "PULLED BACK" : "stayed"} | ${story(from)}`);
  if (last().space !== want) { await ask(`swipe ${right ? "right" : "left"}`); await wait(2500); }
}
working = false; await work;
console.log(`→ pulled back ${pulled} of 8; keys the agent's app got: ${agents.keys.replace(/\s/g, "").length}`);
if (pulled) bad.push(`pulled back after ${pulled} of 8 swipes`);

// 2 and 3. The agent's app comes forward by itself: put the person's back,
// also when its window is on another desktop (macOS slides there first).
for (const [what, p] of [["same desktop", agents], ["another desktop", other]]) {
  let kept = 0;
  for (let i = 0; i < 3; i++) {
    if (last().space !== one) { await ask("swipe left"); await wait(3500); }
    if (last().front !== mine.pid) { await press(mine, "x"); await wait(3500); }
    await wait(3000); // a swipe is remembered for 2.5 s
    const from = seen.length, before = last(); t0 = before.t; const r = await press(p, "x"); t0 = seen[from]?.t ?? t0; await wait(3000);
    const ok = last().front === mine.pid && last().space === one; if (ok) kept++;
    console.log(`steal, ${what} ${i + 1}: ${ok ? "put back" : "LEFT IN FRONT"} | from ${names()[before.front]} | ${story(from)} | ${r.error ?? r.result?.structuredContent?.effect ?? r.result?.content?.[0]?.text?.slice(0, 120)}`);
  }
  console.log(`→ ${what}: put back ${kept} of 3`);
  if (kept < 3) bad.push(`${what}: put back only ${kept} of 3`);
}

// 4. ⌘Tab while the agent works.
working = true; const work2 = (async () => { while (working) { await press(agents, "j"); await wait(300); } })();
let tabs = 0;
for (let i = 0; i < 4; i++) { const from = seen.length, was = last().front; t0 = (await ask("cmdtab")).t; await wait(3000); const ok = last().front !== was; if (ok) tabs++; console.log(`cmd-tab ${i + 1}: ${ok ? "stayed" : "NOT THERE"} | ${story(from)}`); }
working = false; await work2; console.log(`→ cmd-tab held ${tabs} of 4`);

if (mode === "move") { const w = await ask(`windows ${agents.pid}`); console.log("move another app's window to desktop 2:", JSON.stringify(w), JSON.stringify(await ask(`move ${w.windows[0]} ${two}`))); }
for (const p of apps) p.kill(); driver.kill("SIGKILL"); rig.kill();
console.log(bad.length ? `✗ ${bad.join("; ")}` : "✓ the person stays where they swiped to; an app that comes forward by itself is put back");
process.exit(bad.length && mode !== "report" && mode !== "move" ? 1 : 0);
