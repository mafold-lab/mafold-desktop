// An agent's computer run without Electron (src/main/computerRuns/): which
// apps, the program's calls, what is made of the driver's answers, the words
// a program runs in, the driver's own process — a stand-in with the real
// one's answers — and the bar's and the panel's documents. A whole run in a
// real shell is e2e/computerRuns.spec.ts.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/main/log", () => ({ log: () => {} }));

import { readOutcome, syntaxError } from "../src/main/browserRuns/plan";
import { careOfKeys, careOfName, careOfPress, middleOf, thingAt, typesReturn } from "../src/main/computerRuns/care";
import { Drivers } from "../src/main/computerRuns/driver";
import { accessPage, barPage, carePage, readComputerAct, type BarState, type CareState } from "../src/main/computerRuns/pages";
import { appRule, byWords, computerCallHelp, computerNamesToo, pickApp, hasWindow, nextFront, pickWindow, readAnswer, readApps, readComputerCall, readDone, readKeys, readLook, readWindows, wrapComputerProgram } from "../src/main/computerRuns/plan";
import { AgentScreen, fitIn, isIn, monitor } from "../src/main/computerRuns/screens";
import { readRunFace } from "../src/main/validate";

const app = (name: string, id: string, running = false, pid = 0) => ({ name, id, running, pid });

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
    expect(readApps({ apps: [{ name: "A", bundle_id: "a.a", running: false }, { name: "A", bundle_id: "a.a", running: true, pid: 7 }, { name: "kernel", bundle_id: null }, 4] })).toEqual([app("A", "a.a", true, 7)]);
    expect(readApps(null)).toEqual([]);
  });
});

describe("the agent's screen", () => {
  const area = { x: 1512, y: 0, w: 1920, h: 1200 };
  const win = (id: number, x: number, more = {}) => ({ id, pid: 7, title: "", x, y: 40, w: 400, h: 300, shown: true, away: false, z: 1, ...more });
  const driver = (fails = false) => {
    const calls: Array<Record<string, unknown>> = [];
    return { calls, call: async (name: string, a: Record<string, unknown> = {}) => {
      if (name === "list_windows") throw new Error("they are where they were");
      calls.push({ name, ...a });
      if (fails && name === "set_window_frame") throw new Error("no");
      return { text: "", picture: null, data: name === "agent_display" ? { display_id: 9, x: 1512, y: 0, width: 1920, height: 1200 } : {} };
    } };
  };
  it("counts the monitors from the main one, left to right", () => {
    const d = (id: number, x: number) => ({ id, bounds: { x, y: 0, width: 100, height: 50 } });
    expect(monitor([d(1, 0), d(5, 100), d(4, -100)], 1, 2)).toEqual({ id: 4, area: { x: -100, y: 0, w: 100, h: 50 } });
    expect(monitor([d(1, 0), d(5, 100), d(4, -100)], 1, 3)?.id).toBe(5);
    expect(monitor([d(1, 0)], 1, 2)).toBeNull();
  });
  it("keeps a window's size where it fits", () => {
    expect(fitIn(win(1, 0), area)).toEqual({ x: 1552, y: 40, w: 400, h: 300 });
    expect(fitIn({ x: 0, y: 0, w: 5000, h: 5000 }, area)).toEqual({ x: 1552, y: 40, w: 1840, h: 1120 });
    expect(isIn(win(1, 1400), area)).toBe(true);
    expect(isIn(win(1, 1200), area)).toBe(false);
  });
  it("takes the windows somebody could see, once, and puts each back", async () => {
    const d = driver();
    const s = await AgentScreen.ofDriver(d);
    expect(d.calls[0]).toMatchObject({ name: "Mafold", action: "create" });
    expect(await s.gather(d, [win(1, 10), win(2, 20, { shown: false }), win(3, 1600), win(4, 30, { shown: false, away: true })])).toBe(true);
    expect(await s.gather(d, [win(1, 1552), win(4, 1552)])).toBe(false);
    await s.leave(d, true);
    expect(d.calls.filter((c) => c.name === "set_window_frame").map((c) => [c.window_id, c.x])).toEqual([[1, 1552], [4, 1552], [1, 10], [4, 30]]);
    expect(d.calls.at(-1)).toMatchObject({ name: "agent_display", action: "remove", display_id: 9 });
  });
  it("lets be a window that won't go, or won't stay", async () => {
    const no = driver(true);
    const s = await AgentScreen.ofDriver(no);
    expect(s.stuck(win(1, 10))).toBe(false);
    for (let i = 0; i < 5; i++) expect(await s.gather(no, [win(1, 10)])).toBe(false);
    // On another desktop of theirs nobody sees it.
    expect([s.stuck(win(1, 10)), s.stuck(win(1, 10, { shown: false, away: true })), s.stuck(win(1, 1552))]).toEqual([true, false, false]);
    s.again();
    expect(s.stuck(win(1, 10))).toBe(false);
    expect(no.calls.filter((c) => c.name === "set_window_frame")).toHaveLength(1);
    const d = driver();
    for (let i = 0; i < 5; i++) await s.gather(d, [win(2, 10)]);
    expect(d.calls).toHaveLength(3);
  });
});

describe("who is in front once the person's app is taken", () => {
  const apps = [app("WeChat", "com.tencent.xinWeChat", true, 1), app("Notes", "com.apple.Notes", true, 2), app("Cua", "com.trycua.driver", true, 3), app("Chrome", "com.google.Chrome", true, 4)];
  const win = (id: number, pid: number, more = {}) => ({ id, pid, title: "", x: 0, y: 40, w: 400, h: 300, shown: true, away: false, z: 9 - id, ...more });
  const lent = new Set(["com.tencent.xinWeChat", "com.apple.Notes"]);
  it("is the next window of theirs, never one an agent has or the driver's", () => {
    expect(nextFront(apps, [win(1, 1), win(2, 2), win(3, 3), win(4, 99), win(5, 4, { h: 30 }), win(6, 4)], lent)).toMatchObject({ pid: 4, id: 6 });
  });
  it("is none with nothing else on their screen", () => {
    expect(nextFront(apps, [win(1, 1), win(6, 4, { away: true }), win(7, 4, { shown: false })], lent)).toBeNull();
  });
});

describe("the program's calls", () => {
  const call = (o: unknown) => readComputerCall(JSON.stringify(o));
  it("reads each", () => {
    for (const on of ["hidden", 2]) expect(call({ op: "screen", on })).toEqual({ op: "screen", on });
    for (const on of [1, "2", null, 2.5, "here"]) expect(call({ op: "screen", on })).toBeNull();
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
    // The driver's own words for it name its tools, which a program can't call.
    const electron = line({ content: [{ type: "text", text: "Background input refused (background_unavailable): The Electron AX target cannot establish a safe exact background text route on macOS; write the field with set_value(element_token, text)." }], isError: true, structuredContent: { code: "background_unavailable" } });
    expect(() => readAnswer(electron)).toThrow(/app\.fill\(ref, text\).*\{front: true\}/);
    expect(() => readAnswer(electron)).not.toThrow(/set_value/);
    expect(() => readAnswer(line({ content: [{ type: "text", text: "no" }], isError: true, structuredContent: { code: "px_frame_mismatch" } }))).toThrow(/ref from app\.look\(\).*computer\.ask/);
  });
  it("lists windows front first, without slivers", () => {
    const w = (window_id: number, z_index: number, width: number, is_on_screen = true) => ({ window_id, pid: 1, title: "t", z_index, is_on_screen, bounds: { width, height: 100 } });
    const got = readWindows({ windows: [w(1, 9, 500, false), w(2, 1, 500), w(3, 5, 500), w(4, 8, 1)] });
    expect(got.map((x) => x.id)).toEqual([3, 2, 1]);
    expect(pickWindow(got, undefined, "A").id).toBe(3);
    expect(pickWindow(got, 1, "A").id).toBe(1);
    expect(() => pickWindow(got, 99, "A")).toThrow(/no window 99/);
    expect(() => pickWindow([], undefined, "A")).toThrow(/no window open/);
    // Open: on the screen, or on another desktop of theirs. Closed ones stay in the list, hidden.
    expect(hasWindow(readWindows({ windows: [w(1, 1, 500)] }))).toBe(true);
    expect(hasWindow(readWindows({ windows: [{ ...w(1, 1, 500, false), on_current_space: false }] }))).toBe(true);
    expect(hasWindow(readWindows({ windows: [w(1, 1, 500, false)] }))).toBe(false);
    // A strip floating in front isn't the window meant; named, or alone, it is.
    const strip = readWindows({ windows: [{ ...w(6, 99, 240), bounds: { x: 0, y: 0, width: 240, height: 51 } }, w(7, 5, 500), w(8, 4, 500, false)] });
    expect(pickWindow(strip, undefined, "A").id).toBe(7);
    expect(pickWindow(strip, 6, "A").id).toBe(6);
    expect(pickWindow(strip.filter((x) => x.id !== 7), undefined, "A").id).toBe(6);
  });
  it("never lets a password out of a look", () => {
    const { look, refs } = readLook(
      {
        elements: [
          { element_index: 0, element_token: "s1:0", role: "AXButton", label: "Sign in" },
          { element_index: 3, element_token: "s1:3", role: "AXTextField", subrole: "AXSecureTextField", label: "hunter2", title: "Password", value: "hunter2" },
          { element_index: 4, element_token: "s1:4", role: "AXSecureTextField", label: "hunter2", value: "hunter2" },
        ],
        // The driver's rows name the role alone: a password field's is a plain text field's.
        tree_markdown: '- [0] AXButton "Sign in"\n  - [3] AXTextField "Password" = "hunter2" [actions=[confirm]]\n- [4] AXTextField = "hunter2"\n- AXSecureTextField = "hunter2"',
        screenshot_width: 800,
        screenshot_height: 600,
      },
      "Sign in",
    );
    expect(JSON.stringify(look)).not.toContain("hunter2");
    expect(refs.get("e3")).toMatchObject({ secret: true, name: "Password" });
    expect(look.items[1]).toEqual({ ref: "e3", role: "password field", name: "Password" });
    expect(look.text).toContain('- [e0] AXButton "Sign in"');
    expect(look.text).toContain('  - [e3] password field "Password"');
    expect(look.note).toMatch(/app\.shot\(\)/);
    expect([look.w, look.h]).toEqual([800, 600]);
  });
  it("finds a thing by its words, one only", () => {
    const refs = new Map([["e1", { token: "a", secret: false, name: "Send", role: "button" }], ["e2", { token: "b", secret: false, name: "Send later", role: "button" }], ["e3", { token: "c", secret: false, name: "Later today", role: "button" }]]);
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
    expect(computerNamesToo("TypeError: app.press is not a function")).toMatch(/computer has apps, screen, open, ask/);
  });
});

describe.skipIf(process.platform === "win32")("the driver's process", () => {
  const start = async () => {
    const home = mkdtempSync(join(tmpdir(), "cu-home-"));
    const lost = vi.fn();
    const all = new Drivers(join(__dirname, "../e2e/fake-cua.cjs"), home, lost);
    const d = all.driver("mafold-1");
    await d.start();
    const programs = () => readFileSync(join(home, "programs.txt"), "utf8").trim().split("\n").map(Number);
    return { d, all, home, lost, programs, calls: () => readFileSync(join(home, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>) };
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
  const alive = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  it("is one program for all runs, each a session of it, and goes with the last", async () => {
    const { d, all, lost, programs, calls } = await start();
    const two = all.driver("mafold-2");
    await Promise.all([two.start(), d.call("list_apps")]);
    await two.call("list_windows", { pid: 4545 });
    expect(programs()).toHaveLength(1);
    d.stop();
    await vi.waitFor(() => expect(calls().at(-1)).toEqual({ name: "end_session", session: "mafold-1" }));
    expect((await two.call("list_apps")).data.apps).toBeTruthy();
    expect(programs()).toHaveLength(1);
    expect(lost).not.toHaveBeenCalled();
    two.stop();
    await vi.waitFor(() => expect(alive(programs()[0])).toBe(false));
  });
  it("two that start together have the same one", async () => {
    const home = mkdtempSync(join(tmpdir(), "cu-home-"));
    const all = new Drivers(join(__dirname, "../e2e/fake-cua.cjs"), home, () => {});
    const both = [all.driver("a"), all.driver("b")];
    await Promise.all(both.map((x) => x.start()));
    expect(readFileSync(join(home, "programs.txt"), "utf8").trim().split("\n")).toHaveLength(1);
    for (const x of both) x.stop();
  });
  it("one stopped in the middle of a press takes the program with it; what the other asked is asked again", async () => {
    const { d, all, home, lost, programs, calls } = await start();
    const two = all.driver("mafold-2");
    await two.start();
    const { era } = two;
    for (const f of ["slow-click-77", "slow-list_windows-4545"]) writeFileSync(join(home, f), "");
    const press = d.call("click", { pid: 4242, window_id: 77 });
    const asked = two.call("list_windows", { pid: 4545 });
    await vi.waitFor(() => expect(calls().map((c) => c.name).sort()).toEqual(["click", "list_windows"]));
    rmSync(join(home, "slow-list_windows-4545"));
    d.stop();
    await expect(press).rejects.toMatchObject({ code: "ended" });
    expect((await asked).data.windows).toHaveLength(2);
    expect(programs()).toHaveLength(2);
    expect(alive(programs()[0])).toBe(false);
    expect(lost).toHaveBeenCalledTimes(1);
    expect(two.era).toBe(era + 1);
    expect(calls().filter((c) => c.name === "click")).toHaveLength(1);
    two.stop();
  });
  it("a press under way when the program breaks isn't done again", async () => {
    const { d, home, programs, calls } = await start();
    writeFileSync(join(home, "slow-click-77"), "");
    const press = d.call("click", { pid: 4242, window_id: 77 });
    await vi.waitFor(() => expect(calls()).toHaveLength(1));
    process.kill(programs()[0], "SIGKILL");
    await expect(press).rejects.toThrow(/the driver went/);
    expect((await d.call("list_apps")).data.apps).toBeTruthy();
    expect(calls().filter((c) => c.name === "click")).toHaveLength(1);
    d.stop();
  });
  it("says so when it can't start", async () => {
    const exe = join(mkdtempSync(join(tmpdir(), "cu-")), "bad");
    writeFileSync(exe, "#!/bin/sh\nexit 3\n", { mode: 0o755 });
    const one = (path: string) => new Drivers(path, mkdtempSync(join(tmpdir(), "cu-")), () => {}).driver("s");
    await expect(one(exe).start()).rejects.toThrow(/didn't start: it ended \(3\)/);
    await expect(one("/nowhere/cua").start()).rejects.toThrow(/didn't start/);
  });
});

describe("what the person is asked before", () => {
  it("knows a button that sends, pays or deletes by its first word", () => {
    for (const n of ["Send", "send now", "Send Message", "Save and Send", "Submit", "Post", "发送", "发送(S)", "发送 (Enter)", "發送", "傳送", "发表", "确认发送", "送信", "Senden"]) expect(careOfName(n), n).toBe("send");
    for (const n of ["Pay", "Pay $12.00", "Buy Now", "Place your order", "Confirm payment", "立即支付", "付款", "转账", "确认支付"]) expect(careOfName(n), n).toBe("pay");
    for (const n of ["Delete", "Delete Note", "Move to Trash", "Don’t Save", "删除", "确认删除", "清空聊天记录", "移到废纸篓", "Remove…"]) expect(careOfName(n), n).toBe("delete");
  });
  it("asks before paying wherever the word stands in the button (ops 12-29)", () => {
    for (const n of ["极速支付", "免密支付", "微信支付", "支付宝支付", "一键下单", "先用后付", "立即抢购", "继续支付", "确认并支付", "同意协议并支付", "去支付", "¥23.50 极速支付", "免密支付 ¥23.50 已优惠 ¥5.00", "合计 ¥23.5 去结算(2)", "发红包", "塞钱进红包", "立即开通", "确认收货", "发起拼单", "極速付款", "今すぐ購入", "바로 구매", "Continue to payment", "Proceed to checkout", "Complete purchase", "Submit order", "Agree and pay", "Apple Pay", "Slide to pay $8.20"]) expect(careOfName(n), n).toBe("pay");
    for (const n of ["已支付", "待付款", "取消支付", "支付方式", "支付记录", "支付密码", "支付成功", "充值记录", "红包记录", "支付宝", "暂不支付", "Payment methods", "PayPal", "How to pay", "Order history", "我昨天在美团上支付了两次你帮我看看是不是重复了"]) expect(careOfName(n), n).toBeNull();
  });
  it("leaves the rest alone: a chat, a list, a message that has the word", () => {
    for (const n of ["", "File Transfer", "文件传输助手", "Sender", "Sent", "已发送", "Don't send", "不发送", "订阅号", "Payments", "Search", "Save", "Paste", "Postpone", "删除线文字样式的说明在这里可以看到吗", "Send me the file when you have a minute, I am at the office", "Undelete"]) expect(careOfName(n), n).toBeNull();
  });
  it("knows the keys that do", () => {
    const by = (k: string) => careOfKeys(readKeys(k)!);
    for (const k of ["Enter", "cmd+Enter", "ctrl+Enter", "cmd+shift+Enter", "Space"]) expect(by(k), k).toBe("return");
    for (const k of ["shift+Enter", "option+Enter", "Tab", "cmd+s", "a", "Backspace", "cmd+d", "Escape"]) expect(by(k), k).toBeNull();
    expect(by("cmd+Backspace")).toBe("delete");
    expect(by("cmd+shift+d")).toBe("send");
    expect([typesReturn("1111"), typesReturn("a\nb")]).toEqual([false, true]);
  });
  const win = { id: 1, pid: 1, title: "", x: 100, y: 50, w: 400, h: 300, shown: true, away: false, z: 1 };
  const ref = (name: string, role: string, x: number, y: number, w: number, h: number) => ({ token: name, secret: false, name, role, frame: { x, y, w, h } });
  it("finds what a point is on, and never what holds it", () => {
    const refs = [ref("Send me", "group", 100, 50, 400, 300), ref("Row", "cell", 100, 300, 400, 40), ref("Send", "button", 420, 310, 60, 20)];
    const pic = { w: 800, h: 600 };
    expect(thingAt(refs, win, pic, 700, 540)?.name).toBe("Send");
    expect(thingAt(refs, win, pic, 20, 540)?.name).toBe("Row");
    expect(thingAt(refs, win, pic, 20, 20)).toBeNull();
    expect(middleOf(refs[2], win, pic)).toEqual({ x: 700, y: 540 });
  });
  it("asks about a press nobody can read only once something was written", () => {
    expect(careOfPress([null, ""], false)).toBeNull();
    expect(careOfPress([null, ""], true)).toBe("press");
    expect(careOfPress(["", "File Transfer"], true)).toBeNull();
    expect(careOfPress(["Row", "发送"], false)).toBe("send");
  });
});

describe("the bar and the panel", () => {
  const doc = (url: string) => decodeURIComponent(url.slice(url.indexOf(",") + 1));
  const bar: BarState = { name: "claude-code", bold: "claude-code", image: "", accent: "", onAccent: "", who: "agent", words: "claude-code in WeChat", take: "Take over", hand: "Hand back", stop: "Stop" };
  it("draws who works where, and nothing a name could add", () => {
    expect(doc(barPage(bar))).toMatch(/<b>claude-code<\/b> in WeChat.*mafold-cu:take.*mafold-cu:stop/s);
    expect(doc(barPage({ ...bar, who: "you" }))).toMatch(/^(?!.*mafold-cu:take).*mafold-cu:hand/s);
    expect(doc(barPage({ ...bar, who: "asked" }))).toMatch(/mafold-cu:take.*mafold-cu:hand/s);
    expect(doc(barPage({ ...bar, who: "asked", take: "" }))).not.toContain("mafold-cu:take");
    const evil = doc(barPage({ ...bar, name: "<img src=x>", bold: "<img src=x>", words: "<img src=x> in A", image: 'https://a/"><script>', accent: "red;}" }));
    expect(evil).not.toMatch(/<img src=x>|<script>|red;\}/);
    expect(doc(barPage({ ...bar, image: "http://a/b.png" }))).not.toContain("<img");
  });
  it("asks with what goes out, and nothing it holds can add to it", () => {
    const care: CareState = { name: "C", image: "", accent: "", onAccent: "", title: "Send this?", where: "WeChat · File Transfer", what: "1111", picture: "data:image/jpeg;base64,/9j/", at: { x: 0.5, y: 2 }, no: "Don't send", yes: "Send", always: "" };
    const d = doc(carePage(care));
    expect(d).toMatch(/WeChat · File Transfer.*1111.*left:50\.0%;top:100\.0%.*mafold-cu:no.*mafold-cu:yes/s);
    expect(d).not.toContain("mafold-cu:always");
    expect(doc(carePage({ ...care, always: "Always" }))).toContain("mafold-cu:always");
    const evil = doc(carePage({ ...care, what: '<a href="mafold-cu:yes">', where: "<b>", picture: 'data:image/svg+xml;base64,"><script>' }));
    expect(evil).not.toMatch(/<a href="mafold-cu:yes">|<script>|svg/);
  });
  it("hears only its own presses", () => {
    expect(readComputerAct("mafold-cu:stop")).toBe("stop");
    for (const u of ["mafold-cu:quit", "https://a/", "mafold-cu:stop?x"]) expect(readComputerAct(u)).toBeNull();
  });
  it("offers only the setting that is off", () => {
    const words = { title: "T", body: "B", accessibility: "Acc", accessibilityWhy: "", screen: "Scr", screenWhy: "", turnOn: "Turn on", on: "On", reopen: "R", cancel: "Cancel", go: "Continue" };
    const d = doc(accessPage({ accessibility: true, screen: false, words }));
    expect(d).toContain("mafold-cu:screen");
    expect(d).not.toContain("mafold-cu:accessibility");
    expect(d).toContain("mafold-cu:cancel");
    expect(d).not.toContain("mafold-cu:go");
    // Both on: the person goes on, or macOS restarts the app.
    const on = doc(accessPage({ accessibility: true, screen: true, words }));
    expect(on).toContain("mafold-cu:go");
    expect(on).not.toMatch(/mafold-cu:(?:cancel|screen|accessibility)/);
  });
  it("takes a face from the page in its shape only", () => {
    expect(readRunFace({ name: " A ", image: "https://x/y", accent: "#112233", onAccent: "blue", more: 1 })).toEqual({ name: "A", image: "https://x/y", accent: "#112233" });
    expect(readRunFace({ name: "" })).toBeNull();
    expect(readRunFace({ name: "A", image: "javascript:1" })).toEqual({ name: "A" });
  });
});
