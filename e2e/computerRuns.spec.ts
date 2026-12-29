// An agent's program in the person's own apps (cap `computer-runs`,
// src/main/computerRuns/), in the real shell: the door open only while the
// page listens, the program working one app through the driver — a stand-in
// here (fake-cua.cjs), as the real one needs a Mac's grants — the bar at the
// top of the screen with the person's Take over, Hand back and Stop, and what
// is never touched. The real driver in the real app is checked on a Mac.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { launch, startOrigins, type Launched, type Origins } from "./fixtures";

test.skip(process.platform === "win32", "macOS only (Linux for this suite)");

const AGENT = "opsdu:claude-code";
let origins: Origins;
let l: Launched;
const sockets: Socket[] = [];

test.beforeAll(async () => {
  origins = await startOrigins();
});
test.afterAll(async () => {
  await origins.close();
});
test.afterEach(async () => {
  for (const s of sockets.splice(0)) s.destroy();
  await l?.app.close();
});

const driverHome = () => join(l.dirs.userData, "computer-driver");
const calls = (): Array<Record<string, unknown>> => (existsSync(join(driverHome(), "calls.jsonl")) ? readFileSync(join(driverHome(), "calls.jsonl"), "utf8").trim().split("\n").map((x) => JSON.parse(x) as Record<string, unknown>) : []);
const did = (name: string) => calls().filter((c) => c.name === name);
const mark = (name: string) => {
  mkdirSync(driverHome(), { recursive: true });
  writeFileSync(join(driverHome(), name), "");
};

async function open(confirm: "yes" | "no" = "yes", more: Record<string, string> = {}): Promise<void> {
  l = await launch(origins.web, origins.api, { MAFOLD_DESKTOP_TEST_CONFIRM: confirm, MAFOLD_DESKTOP_CUA: join(__dirname, "fake-cua.cjs"), MAFOLD_DESKTOP_HANDS: join(__dirname, "fake-hands.cjs"), ...more });
  await l.page.waitForSelector("#h");
}

const listen = () =>
  l.page.evaluate(() => {
    const w = window as unknown as { __heard: unknown[]; __off: () => void; mafoldHost: { on(n: string, cb: (e: { agent: string }) => void): () => void; computerRuns: { face(a: string, f: unknown): void } } };
    w.__heard = [];
    w.__off = w.mafoldHost.on("computer-runs", (e) => {
      w.__heard.push(e);
      w.mafoldHost.computerRuns.face(e.agent, { name: "Claude Code", accent: "#ff2d9b", onAccent: "#ffffff" });
    });
  });
const heard = () => l.page.evaluate(() => (window as unknown as { __heard: Array<Record<string, unknown>> }).__heard);

const keyFile = () => join(l.dirs.mafoldHome, "computer-door.json");

interface Client {
  s: Socket;
  lines: Array<Record<string, unknown>>;
  send(o: unknown): void;
}
async function knock(agent = AGENT): Promise<Client> {
  await expect.poll(() => existsSync(keyFile())).toBe(true);
  const key = JSON.parse(readFileSync(keyFile(), "utf8")) as { socket: string; token: string };
  const s = connect(key.socket);
  sockets.push(s);
  const lines: Array<Record<string, unknown>> = [];
  let buf = "";
  s.on("data", (d) => {
    buf += d.toString();
    for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
      lines.push(JSON.parse(buf.slice(0, nl)) as Record<string, unknown>);
      buf = buf.slice(nl + 1);
    }
  });
  s.on("error", () => {});
  const c: Client = { s, lines, send: (o) => s.write(`${JSON.stringify(o)}\n`) };
  c.send({ op: "hello", v: 1, token: key.token, agent });
  await expect.poll(() => lines[0]?.ev).toBe("hello");
  return c;
}
const start = (c: Client, program: string, more: Record<string, unknown> = {}) => c.send({ op: "run", id: "1", program, ...more });
const done = async (c: Client) => {
  await expect.poll(() => c.lines.find((x) => x.ev === "done"), { timeout: 20_000 }).toBeTruthy();
  return c.lines.find((x) => x.ev === "done")!;
};

/** The bar's window, once drawn: its document's words, and a press on it. */
const bar = () => l.app.windows().find((w) => decodeURIComponent(w.url()).includes("mafold-cu:stop"));
const barSays = async () => (await bar()?.locator("#w").textContent().catch(() => "")) ?? "";
const press = async (act: string) => {
  // Not shown to take the focus: pressed as the page's own link.
  await bar()!.evaluate((a) => document.querySelector<HTMLAnchorElement>(`a[href="mafold-cu:${a}"]`)!.click(), act).catch(() => {});
};

test("a program works in an app: looks, types, presses, takes a picture", async () => {
  await open();
  expect(existsSync(keyFile())).toBe(false);
  await listen();
  const c = await knock();
  start(
    c,
    `const apps = await computer.apps();
     const app = await computer.open("notepad");
     const before = await app.look();
     const typed = await app.type("1111", { at: "Body" });
     await app.click("Save");
     await app.key("cmd+s");
     const pic = await app.shot("draft"); await sleep(1500);
     const after = await app.look();
     return { uses: apps.map((a) => a.name + ":" + a.use), before: before.items.map((i) => i.ref + " " + i.role + " " + i.name), typed, pic, body: after.items[0].value };`,
  );
  await expect.poll(barSays).toBe("Claude Code in Notepad");
  expect(await done(c)).toMatchObject({
    ok: true,
    value: {
      uses: ["Notepad:yes", "Terminal:look", "1Password:no", "Sketcher:yes"],
      before: ["e0 text area Body", "e1 button Save", "e3 button Send"],
      typed: { done: "confirmed" },
      pic: { name: "draft", window: 77, w: 800, h: 600 },
      body: "1111",
    },
  });
  expect(c.lines.find((x) => x.ev === "shot")).toMatchObject({ name: "draft", jpeg: expect.stringMatching(/^\/9j\//) });
  // It has a window open: worked in as it is, not launched again.
  expect(did("launch_app")).toHaveLength(0);
  expect(did("type_text")).toMatchObject([{ text: "1111", element_token: "s00000001:0", window_id: 77 }]);
  expect(did("click")).toMatchObject([{ element_token: "s00000001:1" }]);
  expect(did("hotkey")).toMatchObject([{ keys: ["cmd", "s"] }]);
  // Nothing in front of the person unless the program asked for it.
  expect(calls().some((x) => x.delivery_mode)).toBe(false);
  // The bar goes with the run.
  await expect.poll(() => bar() === undefined).toBe(true);
  expect((await heard()).map((e) => e.state)).toEqual(["working", "working", "done"]);
  // Nobody listening: the door closes.
  await l.page.evaluate(() => (window as unknown as { __off: () => void }).__off());
  await expect.poll(() => existsSync(keyFile())).toBe(false);
});

test("Take over holds the program, Hand back lets it go on, Stop ends it before the next press", async () => {
  await open();
  await listen();
  const c = await knock();
  start(c, `const app = await computer.open("Notepad"); for (let i = 0; i < 400; i++) { await app.click("Save"); await sleep(40); } return "all";`);
  await expect.poll(() => did("click").length, { timeout: 15_000 }).toBeGreaterThan(1);
  await press("take");
  await expect.poll(barSays).toBe("You have Notepad. Claude Code is waiting");
  await new Promise((r) => setTimeout(r, 200));
  const held = did("click").length;
  await new Promise((r) => setTimeout(r, 500));
  expect(did("click").length).toBe(held);
  await press("hand");
  await expect.poll(() => did("click").length).toBeGreaterThan(held);
  await press("stop");
  expect(await done(c)).toMatchObject({ ok: false, error: "stopped" });
  const ended = did("click").length;
  await new Promise((r) => setTimeout(r, 400));
  expect(did("click").length).toBe(ended);
});

/** The person's hand on the app with this pid (native/hands.m's stand-in). */
const hand = (kind: string, pid: number, esc = false) =>
  l.app.evaluate((_e, [k, p, x]) => (globalThis as unknown as { __hand?: (k: string, p: number, e: boolean) => void }).__hand?.(k as string, p as number, x as boolean), [kind, pid, esc] as const);

test("the person's hands on the app are Take over; on another app, nothing; Escape twice is Stop", async () => {
  await open();
  await listen();
  const c = await knock();
  start(c, `const app = await computer.open("Notepad"); for (let i = 0; i < 400; i++) { await app.click("Save"); await sleep(40); } return "all";`);
  await expect.poll(() => did("click").length, { timeout: 15_000 }).toBeGreaterThan(1);
  await hand("press", 999);
  await hand("key", 999, true);
  await hand("key", 999, true);
  const was = did("click").length;
  await expect.poll(() => did("click").length).toBeGreaterThan(was + 1);
  expect(await barSays()).toBe("Claude Code in Notepad");
  await hand("press", 4242);
  await expect.poll(barSays).toBe("You have Notepad. Claude Code is waiting");
  await new Promise((r) => setTimeout(r, 200));
  const held = did("click").length;
  await new Promise((r) => setTimeout(r, 400));
  expect(did("click").length).toBe(held);
  await press("hand");
  await expect.poll(() => did("click").length).toBeGreaterThan(held);
  await hand("key", 4242, true);
  await hand("key", 4242, true);
  expect(await done(c)).toMatchObject({ ok: false, error: "stopped" });
});

/** The question in the bar's place: its words, once it is up. */
const question = () => l.app.windows().find((w) => decodeURIComponent(w.url()).includes("mafold-cu:yes"));
const asks = async () => (await question()?.locator("#b").innerText().catch(() => "")) ?? "";
const answer = async (act: "yes" | "no" | "always") => {
  await question()!.evaluate((a) => document.querySelector<HTMLAnchorElement>(`a[href="mafold-cu:${a}"]`)!.click(), act).catch(() => {});
};

test("a press that sends waits for a yes, each time: by its name, by the words in the picture, by Return", async () => {
  await open();
  await listen();
  const c = await knock();
  start(
    c,
    `const out = []; const t = async (f) => { try { await f(); out.push("did"); } catch (e) { out.push(e.code); } };
     const app = await computer.open("Notepad");
     await app.type("1111", { at: "Body" });
     await t(() => app.click("Send"));
     await t(() => app.click("Send"));
     await app.shot();
     await t(() => app.click({ x: 700, y: 550 }));
     await t(() => app.key("Enter"));
     await t(() => app.type("a\\nb"));
     await app.click({ x: 60, y: 40 });
     return out;`,
  );
  await expect.poll(asks, { timeout: 15_000 }).toContain("Send this?");
  expect(await asks()).toContain("Notepad · Untitled");
  expect(await asks()).toContain("1111");
  // Nothing went before the answer, and their hands on the app don't take it now.
  expect(did("click")).toHaveLength(0);
  await hand("press", 4242);
  await answer("no");
  await expect.poll(async () => did("click").length + ((await asks()) ? 1 : 0)).toBe(1);
  await expect.poll(asks).toContain("Send this?");
  await answer("yes");
  await expect.poll(() => did("click").length).toBe(1);
  // The window's own words for the point: its Send again.
  await expect.poll(asks).toContain("Send this?");
  expect(did("click")).toHaveLength(1);
  await answer("no");
  await expect.poll(asks).toContain("Press Return in Notepad?");
  expect(did("press_key")).toHaveLength(0);
  await answer("always");
  // The new line in what is typed is let too, and the click on "Save" is nobody's business.
  expect(await done(c)).toMatchObject({ ok: true, value: ["declined", "did", "declined", "did", "did"] });
  expect(did("press_key")).toHaveLength(1);
});

test("an app that names nothing: the picture's words decide, and none after writing asks", async () => {
  await open();
  mark("nameless");
  await listen();
  const c = await knock();
  const words = (w: string) => l.app.evaluate((_e, x) => void ((globalThis as unknown as { __words: string }).__words = x), w);
  await words("File Transfer");
  start(
    c,
    `const app = await computer.open("Notepad"); await app.shot();
     await app.click({ x: 100, y: 100 });
     await app.type("1111");
     await app.click({ x: 100, y: 100 });
     console.log("next"); await sleep(1500);
     const no = await app.click({ x: 700, y: 550 }).catch((e) => e.code);
     console.log("last"); await sleep(1500);
     await app.click({ x: 700, y: 550 });
     return no;`,
  );
  const logged = (t: string) => c.lines.some((x) => x.ev === "log" && x.text === t);
  await expect.poll(() => logged("next"), { timeout: 15_000 }).toBe(true);
  expect(did("click")).toHaveLength(2);
  await words("发送(S)");
  await expect.poll(asks).toContain("Send this?");
  await answer("no");
  await expect.poll(() => logged("last")).toBe(true);
  await words("");
  await expect.poll(asks).toContain("Press this in Notepad?");
  expect(did("click")).toHaveLength(2);
  await answer("yes");
  expect(await done(c)).toMatchObject({ ok: true, value: "declined" });
  expect(did("click")).toHaveLength(3);
});

test("a window the driver has no picture of is taken by macOS itself, and a point of it is refused with the way round", async () => {
  await open();
  mark("cut-window");
  await listen();
  const c = await knock();
  start(
    c,
    `const app = await computer.open("Notepad");
     const none = await app.shot("none").catch((e) => e.message);
     console.log("next"); await sleep(1500);
     const pic = await app.shot("own");
     const point = await app.click({ x: 100, y: 100 }).catch((e) => e.message);
     return { none, pic, point };`,
  );
  await expect.poll(() => c.lines.some((x) => x.ev === "log" && x.text === "next"), { timeout: 15_000 }).toBe(true);
  await l.app.evaluate(() => void ((globalThis as unknown as { __picture: unknown }).__picture = { jpeg: Buffer.from("whole"), h: 749 }));
  // The point's own question, if one comes, isn't what this is about.
  await expect.poll(async () => c.lines.some((x) => x.ev === "done") || (await asks()).includes("Press this in Notepad?"), { timeout: 15_000 }).toBe(true);
  if (!c.lines.some((x) => x.ev === "done")) await answer("yes");
  const { value } = (await done(c)) as { value: { none: string; pic: unknown; point: string } };
  expect(value.none).toContain("No content produced");
  expect(value.pic).toEqual({ name: "own", window: 77, w: 1366, h: 749 });
  expect(value.point).toContain("a ref from app.look()");
  expect(c.lines.find((x) => x.ev === "shot")).toMatchObject({ name: "own", jpeg: Buffer.from("whole").toString("base64") });
});

test("an app that isn't running is launched, once", async () => {
  await open();
  await listen();
  const c = await knock();
  start(c, `const a = await computer.open("Sketcher"); await computer.open("Sketcher"); return (await a.windows()).length;`);
  expect(await done(c)).toMatchObject({ ok: true, value: 1 });
  expect(did("launch_app")).toMatchObject([{ bundle_id: "org.example.Sketcher" }]);
});

const tray = () => l.app.evaluate(() => (globalThis as unknown as { __mafoldTest?: { trayLabels?: () => string[] } }).__mafoldTest?.trayLabels?.() ?? []);
const trayPress = (label: string) => l.app.evaluate((_e, x) => (globalThis as unknown as { __mafoldTest?: { trayPress?: (s: string) => boolean } }).__mafoldTest?.trayPress?.(x) ?? false, label);
const frames = () => did("set_window_frame").map((c) => [c.x, c.y, c.width, c.height]);
const HOME = [10, 40, 400, 300];
const AWAY = [1552, 40, 400, 300];

test("the app is worked in on a hidden screen, and its window is back when the run ends", async () => {
  await open();
  mark("screens");
  await listen();
  const c = await knock();
  start(c, `const app = await computer.open("Notepad"); await app.click("Save"); await app.click("Save"); await sleep(1200); return (await app.windows())[0].x;`);
  await expect.poll(() => did("click").length, { timeout: 15_000 }).toBe(2);
  // Nothing on the person's screen; the menu-bar item says it.
  expect(bar()).toBeUndefined();
  await expect.poll(tray).toEqual(expect.arrayContaining(["Claude Code in Notepad", "Take over", "Stop"]));
  expect(await done(c)).toMatchObject({ ok: true, value: 1552 });
  await expect.poll(() => did("agent_display").map((x) => x.action)).toEqual(["create", "remove"]);
  expect(frames()).toEqual([AWAY, HOME]);
  await expect.poll(tray).not.toContain("Stop");
});

test("Take over brings the window to the person, Hand back takes it away, and a stop in the middle puts it back", async () => {
  await open();
  mark("screens");
  await listen();
  const c = await knock();
  start(c, `const app = await computer.open("Notepad"); for (let i = 0; i < 400; i++) { await app.click("Save"); await sleep(40); } return "all";`);
  await expect.poll(() => did("click").length, { timeout: 15_000 }).toBeGreaterThan(1);
  await expect.poll(() => trayPress("Take over")).toBe(true);
  await expect.poll(barSays).toBe("You have Notepad. Claude Code is waiting");
  await expect.poll(() => did("bring_to_front").length).toBe(1);
  await new Promise((r) => setTimeout(r, 300));
  expect(frames()).toEqual([AWAY, HOME]);
  await press("hand");
  await expect.poll(frames).toEqual([AWAY, HOME, AWAY]);
  await expect.poll(bar).toBeUndefined();
  await expect.poll(() => trayPress("Stop")).toBe(true);
  expect(await done(c)).toMatchObject({ ok: false, error: "stopped" });
  await expect.poll(frames).toEqual([AWAY, HOME, AWAY, HOME]);
});

test("an app the person is in stays theirs, one that won't move is worked in there, and a question comes to their screen", async () => {
  await open();
  mark("screens");
  mark("in-notepad");
  await listen();
  const c = await knock();
  start(c, `const app = await computer.open("Notepad"); await app.click("Save"); await sleep(1200); return "ok";`);
  await expect.poll(barSays).toBe("Claude Code in Notepad");
  expect(await done(c)).toMatchObject({ ok: true });
  expect(did("agent_display")).toHaveLength(0);
  expect(frames()).toEqual([]);
  rmSync(join(driverHome(), "in-notepad"));
  mark("full-screen");
  const c2 = await knock();
  start(
    c2,
    `const later = await computer.open("Notepad"); const late = await computer.screen("here").catch((e) => e.code); await later.click("Save");
     await later.type("1111", { at: "Body" }); const sent = await later.click("Send").catch((e) => e.code); return { late, sent };`,
  );
  await expect.poll(asks, { timeout: 15_000 }).toContain("Send this?");
  await answer("no");
  expect(await done(c2)).toMatchObject({ ok: true, value: { late: "call", sent: "declined" } });
  // Tried once, then let be.
  expect(did("set_window_frame")).toHaveLength(1);
});

test("a monitor that isn't there is said, and here is here", async () => {
  await open();
  mark("screens");
  await listen();
  const c = await knock();
  start(c, `const no = await computer.screen(3).catch((e) => e.message); await computer.screen("here"); const app = await computer.open("Notepad"); await app.click("Save"); return no;`);
  expect(await done(c)).toMatchObject({ ok: true, value: expect.stringContaining("no monitor 3") });
  expect(did("agent_display")).toHaveLength(0);
});

test("computer.ask hands the app over with its reason", async () => {
  await open();
  await listen();
  const c = await knock();
  start(c, `const app = await computer.open("Notepad"); await computer.ask("sign in"); return "back";`);
  await expect.poll(barSays).toBe("Claude Code needs you: sign in");
  await press("hand");
  expect(await done(c)).toMatchObject({ ok: true, value: "back" });
});

test("three agents at once, a desktop each; an app is one agent's at a time", async () => {
  await open("yes", { MAFOLD_DESKTOP_DESKTOPS: join(__dirname, "fake-desktops.cjs") });
  await listen();
  const desktops = () => l.app.evaluate(() => (globalThis as unknown as { __desktops: string[] }).__desktops);
  const [a, b, c, d] = [await knock("opsdu:one"), await knock("opsdu:two"), await knock("opsdu:three"), await knock("opsdu:four")];
  const loop = (app: string) => `const app = await computer.open(${JSON.stringify(app)}); console.log("in"); for (let i = 0; i < 900; i++) { await app.click("Save"); await sleep(40); }`;
  const says = (x: Client) => x.lines.filter((y) => y.ev === "log").map((y) => y.text);
  start(a, loop("Notepad"));
  await expect.poll(() => says(a), { timeout: 15_000 }).toEqual(["in"]);
  start(b, loop("Sketcher"));
  await expect.poll(() => says(b), { timeout: 15_000 }).toEqual(["in"]);
  start(c, `const app = await computer.open("Notepad"); return (await app.look()).window;`);
  await expect.poll(() => says(c), { timeout: 15_000 }).toEqual(["(another agent is working in Notepad: waiting for it to end)"]);
  start(d, `return 1`);
  await expect.poll(() => d.lines.at(-1)).toMatchObject({ ev: "error", error: "busy" });
  // Each app on its agent's own desktop, and then in the person's row.
  expect(did("set_window_frame")).toMatchObject([{ window_id: 77, x: 1552, y: 170 }, { window_id: 79, x: 3064, y: 170 }]);
  await expect.poll(desktops).toEqual(expect.arrayContaining(["open [1] Used by Mafold", "open [2] Used by Mafold", "shut 1", "shut 2"]));
  expect(did("agent_display")).toHaveLength(0);
  expect((await tray()).filter((x) => x.includes(" in "))).toEqual(["Claude Code in Notepad", "Claude Code in Sketcher"]);
  expect(bar()).toBeUndefined();
  // Both at work at the same time.
  const clicks = (id: number) => did("click").filter((x) => x.pid === id || x.window_id === id).length;
  const [n, s] = [clicks(77), clicks(79)];
  await expect.poll(() => clicks(77) > n && clicks(79) > s).toBe(true);
  // Their hands on one: that one waits where it is, the other goes on.
  await hand("press", 4545);
  await expect.poll(barSays).toBe("You have Sketcher. Claude Code is waiting");
  await expect.poll(() => did("bring_to_front")).toMatchObject([{ pid: 4545, window_id: 79 }]);
  expect(did("set_window_frame")).toHaveLength(2);
  const on = clicks(77);
  await expect.poll(() => clicks(77)).toBeGreaterThan(on + 2);
  await press("stop");
  expect(await done(b)).toMatchObject({ ok: false, error: "stopped" });
  expect(a.lines.some((x) => x.ev === "done")).toBe(false);
  // The first ends: its app goes back, and to the one that waited.
  a.send({ op: "stop", run: a.lines.find((x) => x.ev === "run")!.run });
  expect(await done(c)).toMatchObject({ ok: true, value: 77 });
  await expect.poll(() => did("set_window_frame").at(-1)).toMatchObject({ window_id: 77, x: 10, y: 40 });
});

test("never the passwords; a terminal only looked at; no key where a password could take it", async () => {
  await open();
  mark("password-window");
  await listen();
  const c = await knock();
  start(
    c,
    `const no = []; const t = async (f) => { try { await f(); no.push("did"); } catch (e) { no.push(e.code); } };
     await t(() => computer.open("1Password"));
     const term = await computer.open("Terminal"); await term.look(); await t(() => term.type("rm -rf /"));
     const app = await computer.open("Notepad"); const seen = JSON.stringify(await app.look());
     await t(() => app.click("Password")); await t(() => app.fill("e2", "x")); await t(() => app.type("x")); await t(() => app.key("Enter"));
     await t(() => app.type("x", { at: "Body" }));
     return { no, leaked: seen.includes("hunter2") };`,
  );
  expect(await done(c)).toMatchObject({ ok: true, value: { no: ["refused", "refused", "password", "password", "password", "password", "did"], leaked: false } });
  expect(did("type_text")).toHaveLength(1);
  expect(did("set_value")).toHaveLength(0);
});

test("no is no; the two macOS settings are asked for, and the run goes on once they are on", async () => {
  await open("no");
  await listen();
  const c = await knock();
  start(c, `await computer.open("Notepad")`);
  expect(await done(c)).toMatchObject({ ok: false, error: "denied" });
  expect(did("launch_app")).toHaveLength(0);
  await l.app.close();

  await open();
  mark("need-access");
  await listen();
  const d = await knock();
  start(d, `await computer.open("Notepad"); return "in";`);
  await expect.poll(() => d.lines.some((x) => x.ev === "state" && x.state === "needs-you"), { timeout: 15_000 }).toBe(true);
  const panel = () => l.app.windows().find((w) => decodeURIComponent(w.url()).includes("mafold-cu:accessibility"));
  await expect.poll(() => !!panel()).toBe(true);
  expect(did("launch_app")).toHaveLength(0);
  rmSync(join(driverHome(), "need-access"));
  expect(await done(d)).toMatchObject({ ok: true, value: "in" });
  await expect.poll(() => panel() === undefined).toBe(true);
});

test("Screen Recording turned on holds the run: macOS restarts the app then, and the client may start over", async () => {
  await open();
  mark("need-screen");
  await listen();
  const states = (c: Client) => c.lines.filter((x) => x.ev === "state");
  const panel = () => l.app.windows().find((w) => decodeURIComponent(w.url()).includes("mafold-cu:go"));
  const c = await knock();
  start(c, `await computer.open("Notepad"); return "in";`);
  await expect.poll(() => states(c).at(-1), { timeout: 15_000 }).toMatchObject({ state: "needs-you", settings: true });
  rmSync(join(driverHome(), "need-screen"));
  // On now, and still nothing is opened: the person goes on, or macOS restarts it.
  await expect.poll(() => !!panel(), { timeout: 15_000 }).toBe(true);
  await l.page.waitForTimeout(2000);
  expect(states(c).at(-1)).toMatchObject({ state: "needs-you", settings: true });
  expect(did("launch_app")).toHaveLength(0);
  await panel()!.evaluate(() => document.querySelector<HTMLAnchorElement>('a[href="mafold-cu:go"]')!.click()).catch(() => {});
  expect(await done(c)).toMatchObject({ ok: true, value: "in" });
  expect(states(c).at(-1)!.settings).toBeUndefined();

  // An app is open already: what was done there isn't done twice.
  const e = await knock();
  start(e, `const n = await computer.open("Notepad"); await n.type("once"); console.log("typed"); await sleep(1500); await computer.open("Notepad");`);
  await expect.poll(() => e.lines.some((x) => x.ev === "log"), { timeout: 15_000 }).toBe(true);
  mark("need-screen");
  await expect.poll(() => states(e).at(-1)?.state, { timeout: 15_000 }).toBe("needs-you");
  expect(states(e).at(-1)!.settings).toBeUndefined();
  rmSync(join(driverHome(), "need-screen"));
  e.s.destroy();

  // The app quits while the settings are asked for: the last it said is that.
  const q = await knock();
  mark("need-screen");
  start(q, `await computer.open("Notepad")`);
  await expect.poll(() => states(q).at(-1), { timeout: 15_000 }).toMatchObject({ settings: true });
  const gone = new Promise((r) => q.s.on("close", r));
  await l.app.close();
  await gone;
  const end = q.lines.find((x) => x.ev === "done");
  if (end) expect(end).toMatchObject({ ok: false, error: "closed" });
});
