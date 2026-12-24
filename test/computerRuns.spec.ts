// An agent's computer run without Electron (src/main/computerRuns/): which
// apps, the program's calls, what is made of the driver's answers, the words
// a program runs in, the driver's own process — a stand-in with the real
// one's answers — and the bar's and the panel's documents. A whole run in a
// real shell is e2e/computerRuns.spec.ts.

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/main/log", () => ({ log: () => {} }));

import { readOutcome, syntaxError } from "../src/main/browserRuns/plan";
import { Driver } from "../src/main/computerRuns/driver";
import { accessPage, barPage, readComputerAct, type BarState } from "../src/main/computerRuns/pages";
import { appRule, byWords, computerCallHelp, computerNamesToo, pickApp, pickWindow, readAnswer, readApps, readComputerCall, readDone, readKeys, readLook, readWindows, wrapComputerProgram } from "../src/main/computerRuns/plan";
import { readRunFace } from "../src/main/validate";

const app = (name: string, id: string, running = false) => ({ name, id, running });

describe("which apps", () => {
  it("never lends the passwords, the system's questions or Mafold itself", () => {
    for (const id of ["com.mafold.desktop", "com.1password.1password", "com.apple.Passwords", "com.apple.keychainaccess", "com.bitwarden.desktop", "com.apple.systempreferences", "com.apple.SecurityAgent", "com.apple.LocalAuthentication.UIAgent", ""]) expect(appRule(id), id).toBe("no");
  });
  it("only looks at a terminal", () => {
    for (const id of ["com.apple.Terminal", "com.googlecode.iterm2", "dev.warp.Warp-Stable", "com.mitchellh.ghostty", "com.apple.ScriptEditor2"]) expect(appRule(id), id).toBe("look");
  });
  it("asks about the rest, a name that only starts alike too", () => {
    for (const id of ["com.tencent.xinWeChat", "com.apple.Notes", "com.apple.finder", "com.apple.passwordsfan", "com.apple.terminals"]) expect(appRule(id), id).toBe("yes");
  });

  const apps = [app("WeChat", "com.tencent.xinWeChat", true), app("Notes", "com.apple.Notes"), app("Notion", "notion.id"), app("Notion Calendar", "com.cron.electron"), app("ghost", "")];
  it("finds the one meant, by id, by name, by part of one name", () => {
    expect(pickApp(apps, "com.apple.notes").name).toBe("Notes");
    expect(pickApp(apps, " wechat.app ").name).toBe("WeChat");
    expect(pickApp(apps, "Notion").id).toBe("notion.id");
    expect(pickApp(apps, "calendar").id).toBe("com.cron.electron");
    expect(() => pickApp(apps, "not")).toThrow(/do you mean Notes \(com.apple.Notes\), Notion/);
    expect(() => pickApp(apps, "ghost")).toThrow(/no app here/);
  });
  it("reads the driver's list: one row an id, those with one", () => {
    expect(readApps({ apps: [{ name: "A", bundle_id: "a.a", running: false }, { name: "A", bundle_id: "a.a", running: true }, { name: "kernel", bundle_id: null }, 4] })).toEqual([app("A", "a.a", true)]);
    expect(readApps(null)).toEqual([]);
  });
});

describe("the program's calls", () => {
  const call = (o: unknown) => readComputerCall(JSON.stringify(o));
  it("reads each", () => {
    expect(call({ op: "open", name: " Notes " })).toEqual({ op: "open", name: "Notes" });
    expect(call({ op: "click", app: "a.a", target: "e12" })).toEqual({ op: "click", app: "a.a", target: { ref: "e12" }, count: 1, button: "left" });
    expect(call({ op: "click", app: "a.a", target: { x: 10.4, y: 2 }, count: 2, button: "right", front: true, window: 7 })).toEqual({ op: "click", app: "a.a", window: 7, front: true, target: { x: 10, y: 2 }, count: 2, button: "right" });
    expect(call({ op: "type", app: "a.a", text: "1111", at: "Message" })).toEqual({ op: "type", app: "a.a", text: "1111", at: { words: "Message" } });
    expect(call({ op: "key", app: "a.a", key: "cmd+s" })).toEqual({ op: "key", app: "a.a", keys: ["cmd", "s"] });
    expect(call({ op: "scroll", app: "a.a", by: -900 })).toEqual({ op: "scroll", app: "a.a", by: -50 });
    expect(call({ op: "shot", app: "a.a", name: "../a/b" })).toEqual({ op: "shot", app: "a.a", name: "..ab" });
  });
  it("refuses the rest, and says how it is written", () => {
    for (const o of [{ op: "click", app: "a", target: { x: -1, y: 0 } }, { op: "click", app: "a", target: "e1", count: 9 }, { op: "look" }, { op: "look", app: "a", window: "1" }, { op: "type", app: "a", text: "" }, { op: "key", app: "a", key: "hyper+x" }, { op: "scroll", app: "a", by: 0 }, { op: "launch_missiles", app: "a" }, null]) expect(call(o), JSON.stringify(o)).toBeNull();
    expect(computerCallHelp('{"op":"key"}')).toMatch(/cmd\+s/);
    expect(computerCallHelp('{"op":"constructor"}')).toBe("not a call the shell knows");
  });
  it("names keys as the driver does", () => {
    expect(readKeys("Enter")).toEqual(["return"]);
    expect(readKeys("Command+Shift+ArrowUp")).toEqual(["cmd", "shift", "up"]);
    expect(readKeys("cmd++")).toEqual(["cmd", "+"]);
    expect(readKeys("+")).toEqual(["+"]);
    expect(readKeys("F5")).toEqual(["f5"]);
    for (const k of ["", "cmd", "cmd+", "cmd+cmd+s", "ab", 5]) expect(readKeys(k), String(k)).toBeNull();
  });
});

describe("the driver's answers", () => {
  const line = (result: unknown) => JSON.stringify({ ok: true, result });
  it("takes a refusal as the call's error, in the program's words", () => {
    expect(() => readAnswer('{"ok":false,"error":"Unknown tool: nope"}')).toThrow("Unknown tool: nope");
    expect(() => readAnswer("nonsense")).toThrow(/something else/);
    expect(() => readAnswer(line({ content: [{ type: "text", text: "No route." }], isError: true, structuredContent: { code: "background_unavailable", escalation: { recommended: "foreground" } } }))).toThrow(/No route.*\{front: true\}/);
    expect(() => readAnswer(line({ content: [], isError: true, structuredContent: { refusal: { code: "stale_element_token" } } }))).toThrow(/older look/);
  });
  it("lists windows front first, without slivers", () => {
    const w = (window_id: number, z_index: number, width: number, is_on_screen = true) => ({ window_id, pid: 1, title: "t", z_index, is_on_screen, bounds: { width, height: 100 } });
    const got = readWindows({ windows: [w(1, 9, 500, false), w(2, 1, 500), w(3, 5, 500), w(4, 8, 1)] });
    expect(got.map((x) => x.id)).toEqual([3, 2, 1]);
    expect(pickWindow(got, undefined, "A").id).toBe(3);
    expect(pickWindow(got, 1, "A").id).toBe(1);
    expect(() => pickWindow(got, 99, "A")).toThrow(/no window 99/);
    expect(() => pickWindow([], undefined, "A")).toThrow(/no window open/);
  });
  it("never lets a password out of a look", () => {
    const { look, refs } = readLook(
      {
        elements: [
          { element_index: 0, element_token: "s1:0", role: "AXButton", label: "Sign in" },
          { element_index: 3, element_token: "s1:3", role: "AXTextField", subrole: "AXSecureTextField", label: "hunter2", title: "Password", value: "hunter2" },
          { element_index: 4, element_token: "s1:4", role: "AXSecureTextField", label: "hunter2", value: "hunter2" },
        ],
        tree_markdown: '- [0] AXButton "Sign in"\n- [3] AXSecureTextField "Password" = "hunter2"\n- [4] AXSecureTextField = "hunter2"',
        screenshot_width: 800,
        screenshot_height: 600,
      },
      "Sign in",
    );
    expect(JSON.stringify(look)).not.toContain("hunter2");
    expect(refs.get("e3")).toMatchObject({ secret: true, name: "Password" });
    expect(look.items[1]).toEqual({ ref: "e3", role: "password field", name: "Password" });
    expect(look.text).toContain('- [e0] AXButton "Sign in"');
    expect(look.note).toMatch(/app\.shot\(\)/);
    expect([look.w, look.h]).toEqual([800, 600]);
  });
  it("finds a thing by its words, one only", () => {
    const refs = new Map([["e1", { token: "a", secret: false, name: "Send" }], ["e2", { token: "b", secret: false, name: "Send later" }], ["e3", { token: "c", secret: false, name: "Later today" }]]);
    expect(byWords(refs, "send").token).toBe("a");
    expect(() => byWords(refs, "later")).toThrow(/2 things.*e2.*e3/);
    expect(() => byWords(refs, "nope")).toThrow(/nothing/);
  });
  it("says when an action may have done nothing", () => {
    const a = (effect: string) => ({ text: "", data: { effect }, picture: null });
    expect(readDone(a("confirmed"))).toEqual({ done: "confirmed" });
    expect(readDone(a("unverifiable"))).toEqual({ done: "unsure" });
    expect(readDone(a("suspected_noop")).note).toMatch(/front/);
  });
});

describe("the program", () => {
  const run = async (program: string, answer: (o: Record<string, unknown>) => unknown) => {
    const asked: Array<Record<string, unknown>> = [];
    const said = await runInNewContext(wrapComputerProgram(program), {
      window: {
        mafoldRun: {
          call: (j: string) => {
            const o = JSON.parse(j) as Record<string, unknown>;
            asked.push(o);
            return Promise.resolve(JSON.stringify(answer(o)));
          },
          log: () => {},
        },
      },
      setTimeout,
    });
    return { asked, out: readOutcome(said) };
  };
  it("hands each call over with its app and its options", async () => {
    const { asked, out } = await run('const n = await computer.open("Notes"); await n.type("1111", { at: "Body" }); await n.click({ x: 1, y: 2 }, { front: true }); await n.look({ find: "a" }); return n.name;', (o) => ({ value: o.op === "open" ? { id: "com.apple.Notes", name: "Notes" } : null }));
    expect(out).toEqual({ ok: true, value: "Notes" });
    expect(asked).toEqual([
      { op: "open", name: "Notes" },
      { op: "type", app: "com.apple.Notes", at: "Body", text: "1111" },
      { op: "click", app: "com.apple.Notes", front: true, target: { x: 1, y: 2 } },
      { op: "look", app: "com.apple.Notes", find: "a" },
    ]);
    for (const o of asked) expect(readComputerCall(JSON.stringify(o)), String(o.op)).not.toBeNull();
  });
  it("throws what was refused, with its code", async () => {
    const { out } = await run('await computer.open("Passwords")', () => ({ error: "refused", message: "never" }));
    expect(out).toMatchObject({ ok: false, code: "refused" });
  });
  it("says where it is wrong, and what there is", () => {
    expect(syntaxError("return (", wrapComputerProgram)).toMatch(/line/);
    expect(syntaxError("return 1", wrapComputerProgram)).toBeNull();
    expect(computerNamesToo("TypeError: app.press is not a function")).toMatch(/computer has apps, open, ask/);
  });
});

describe.skipIf(process.platform === "win32")("the driver's process", () => {
  const start = async () => {
    const home = mkdtempSync(join(tmpdir(), "cu-home-"));
    const d = new Driver({ exe: join(__dirname, "../e2e/fake-cua.cjs"), home, session: "mafold-1" });
    await d.start();
    return { d, calls: () => readFileSync(join(home, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>) };
  };
  it("asks under its run's name, and is gone when stopped", async () => {
    const { d, calls } = await start();
    expect((await d.call("list_windows", { pid: 4242 })).data.windows).toHaveLength(2);
    const shot = await d.call("get_window_state", { pid: 4242, window_id: 77, include_accessibility_tree: false });
    expect(shot.picture).toMatch(/^\/9j\//);
    await expect(d.call("nope")).rejects.toThrow(/Unknown tool/);
    expect(calls()[0]).toEqual({ name: "list_windows", pid: 4242, session: "mafold-1" });
    d.stop();
    await expect(d.call("list_windows")).rejects.toMatchObject({ code: "ended" });
  });
  it("says so when it can't start", async () => {
    const exe = join(mkdtempSync(join(tmpdir(), "cu-")), "bad");
    writeFileSync(exe, "#!/bin/sh\nexit 3\n", { mode: 0o755 });
    await expect(new Driver({ exe, home: mkdtempSync(join(tmpdir(), "cu-")), session: "s" }).start()).rejects.toThrow(/didn't start: it ended \(3\)/);
    await expect(new Driver({ exe: "/nowhere/cua", home: mkdtempSync(join(tmpdir(), "cu-")), session: "s" }).start()).rejects.toThrow(/didn't start/);
  });
});

describe("the bar and the panel", () => {
  const doc = (url: string) => decodeURIComponent(url.slice(url.indexOf(",") + 1));
  const bar: BarState = { name: "claude-code", bold: "claude-code", image: "", accent: "", onAccent: "", who: "agent", words: "claude-code in WeChat", take: "Take over", hand: "Hand back", stop: "Stop" };
  it("draws who works where, and nothing a name could add", () => {
    expect(doc(barPage(bar))).toMatch(/<b>claude-code<\/b> in WeChat.*mafold-cu:take.*mafold-cu:stop/s);
    expect(doc(barPage({ ...bar, who: "you" }))).toContain("mafold-cu:hand");
    const evil = doc(barPage({ ...bar, name: "<img src=x>", bold: "<img src=x>", words: "<img src=x> in A", image: 'https://a/"><script>', accent: "red;}" }));
    expect(evil).not.toMatch(/<img src=x>|<script>|red;\}/);
    expect(doc(barPage({ ...bar, image: "http://a/b.png" }))).not.toContain("<img");
  });
  it("hears only its own presses", () => {
    expect(readComputerAct("mafold-cu:stop")).toBe("stop");
    for (const u of ["mafold-cu:quit", "https://a/", "mafold-cu:stop?x"]) expect(readComputerAct(u)).toBeNull();
  });
  it("offers only the setting that is off", () => {
    const words = { title: "T", body: "B", accessibility: "Acc", accessibilityWhy: "", screen: "Scr", screenWhy: "", turnOn: "Turn on", on: "On", later: "", cancel: "Cancel" };
    const d = doc(accessPage({ accessibility: true, screen: false, words }));
    expect(d).toContain("mafold-cu:screen");
    expect(d).not.toContain("mafold-cu:accessibility");
  });
  it("takes a face from the page in its shape only", () => {
    expect(readRunFace({ name: " A ", image: "https://x/y", accent: "#112233", onAccent: "blue", more: 1 })).toEqual({ name: "A", image: "https://x/y", accent: "#112233" });
    expect(readRunFace({ name: "" })).toBeNull();
    expect(readRunFace({ name: "A", image: "javascript:1" })).toEqual({ name: "A" });
  });
});
