// An agent's browser run without Electron (src/main/browserRuns/): the door's
// frames and its socket — a real one, in a temp folder — the program's calls,
// and the words a program runs in, run here in a context of their own against
// a stand-in for its preload. That a program really works in a site tab, in a
// real shell, is e2e/browserRuns.spec.ts.

import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/main/log", () => ({ log: () => {} }));

import { Door, type DoorClient, type DoorKey } from "../src/main/browserRuns/door";
import { BROWSER_NAMES, callHelp, CDP_ALLOWED, CDP_TYPING, eventLine, leftOpen, LineReader, MAX_PROGRAM, MAX_RUN_MS, MAX_VALUE, namesToo, ownProfileName, pickFiles, readDoorRequest, readOutcome, readRunCall, RUN_MS, syntaxError, TAB_NAMES, wrapProgram } from "../src/main/browserRuns/plan";

const TOKEN = "a".repeat(64);

describe("the door's frames", () => {
  it("reads a hello, a run and a stop, and nothing else", () => {
    expect(readDoorRequest(JSON.stringify({ op: "hello", v: 1, token: TOKEN, agent: "opsdu:claude-code" }))).toEqual({ op: "hello", v: 1, token: TOKEN, agent: "opsdu:claude-code" });
    expect(readDoorRequest(JSON.stringify({ op: "hello", v: 1, token: "short", agent: "opsdu:claude-code" }))).toBeNull();
    expect(readDoorRequest(JSON.stringify({ op: "hello", v: 1, token: TOKEN, agent: "no spaces" }))).toBeNull();

    const run = readDoorRequest(JSON.stringify({ op: "run", id: "1", program: "return 1" }));
    expect(run).toEqual({ op: "run", id: "1", files: [], program: "return 1", profile: "default", timeout_ms: RUN_MS });
    expect(readDoorRequest(JSON.stringify({ op: "run", id: "1", program: "return 1", profile: "p-0a1b2c3d", timeout_ms: 5_000 }))).toMatchObject({ profile: "p-0a1b2c3d", timeout_ms: 5_000 });
    expect(readDoorRequest(JSON.stringify({ op: "run", id: "1", program: "x", profile: "own" }))).toMatchObject({ profile: "own" });
    expect(readDoorRequest(JSON.stringify({ op: "run", id: "1", program: "x", timeout_ms: 1e12 }))).toMatchObject({ timeout_ms: MAX_RUN_MS });
    expect(readDoorRequest(JSON.stringify({ op: "run", id: "1", program: "x", profile: "chrome:Default" }))).toBeNull();
    expect(readDoorRequest(JSON.stringify({ op: "run", id: "1", program: "   " }))).toBeNull();
    expect(readDoorRequest(JSON.stringify({ op: "run", id: "1", program: "x".repeat(MAX_PROGRAM + 1) }))).toBeNull();
    expect(readDoorRequest(JSON.stringify({ op: "run", id: "has space", program: "x" }))).toBeNull();

    expect(readDoorRequest(JSON.stringify({ op: "stop", run: "6f1d2c3b-1111-4222-8333-944445555666" }))).toEqual({ op: "stop", run: "6f1d2c3b-1111-4222-8333-944445555666" });
    expect(readDoorRequest(JSON.stringify({ op: "run", id: "1", program: "x" }))).toMatchObject({ files: [] });
    expect(readDoorRequest(JSON.stringify({ op: "run", id: "1", program: "x", files: ["/tmp/a.zip", "/tmp/a.zip"] }))).toMatchObject({ files: ["/tmp/a.zip"] });
    for (const files of ["/tmp/a.zip", ["a.zip"], ["../a.zip"], [7], Array.from({ length: 21 }, (_, i) => `/tmp/${i}`)]) {
      expect(readDoorRequest(JSON.stringify({ op: "run", id: "1", program: "x", files })), JSON.stringify(files)).toBeNull();
    }
    expect(readDoorRequest(JSON.stringify({ op: "stop", run: "nope" }))).toBeNull();
    expect(readDoorRequest("not json")).toBeNull();
    expect(readDoorRequest("[1,2]")).toBeNull();
    expect(readDoorRequest(JSON.stringify({ op: "eval", code: "1" }))).toBeNull();
  });

  // What Rust's JSON reader refuses, and the whole line with it (ops 12-23: a
  // run whose answer held half an emoji never ended for the cli).
  it("never sends half an emoji", () => {
    const half = "😀".slice(0, 1);
    const said = (value: unknown) => eventLine({ ev: "done", run: "r", ok: true, value });
    expect(said(`ok ${half}`)).toBe(`{"ev":"done","run":"r","ok":true,"value":"ok \\ufffd"}\n`);
    expect(JSON.parse(said({ [half]: ["😀".slice(1), "\ud83d\ud83d"] })).value).toEqual({ "\ufffd": ["\ufffd", "\ufffd\ufffd"] });
    // A whole one, and text that only spells an escape out, are left alone.
    for (const whole of ["ok 😀", "\\ud83d", "\\\\ud83d", 'a\n"b"\\']) expect(JSON.parse(said(whole)).value).toBe(whole);
    expect(JSON.parse(said(`\\${half}`)).value).toBe("\\\ufffd");
  });

  it("splits lines across chunks, and refuses one too long", () => {
    const r = new LineReader(16);
    expect(r.push(Buffer.from('{"a":'))).toEqual([]);
    expect(r.push(Buffer.from('1}\r\n{"b":2}\n\n{"c"'))).toEqual(['{"a":1}', '{"b":2}']);
    expect(r.push(Buffer.from(":3}\n"))).toEqual(['{"c":3}']);
    expect(new LineReader(4).push(Buffer.from("12345\n"))).toBeNull();
    const slow = new LineReader(4);
    expect(slow.push(Buffer.from("123"))).toEqual([]);
    expect(slow.push(Buffer.from("45"))).toBeNull();
  });
});

describe("the program's calls", () => {
  const call = (o: unknown) => readRunCall(JSON.stringify(o));

  it("reads each call, clipped to what the shell takes", () => {
    expect(call({ op: "open", url: "https://example.com/a?b=1" })).toEqual({ op: "open", url: "https://example.com/a?b=1" });
    expect(call({ op: "open", url: "https://example.com/", stack: "  Tokyo\n flights " })).toEqual({ op: "open", url: "https://example.com/", stack: "Tokyo flights" });
    expect(call({ op: "open", url: "https://example.com/", stack: "x".repeat(100) })).toMatchObject({ stack: "x".repeat(64) });
    expect(call({ op: "open", url: "https://example.com/", stack: "  " })).toEqual({ op: "open", url: "https://example.com/" });
    expect(call({ op: "open", url: "https://example.com/", stack: 7 })).toEqual({ op: "open", url: "https://example.com/" });
    expect(call({ op: "open", url: "file:///etc/passwd" })).toBeNull();
    expect(call({ op: "open", url: "javascript:alert(1)" })).toBeNull();
    expect(call({ op: "tabs" })).toEqual({ op: "tabs" });
    expect(call({ op: "row" })).toEqual({ op: "row" });
    expect(call({ op: "row", close: ["site:2"] })).toEqual({ op: "row", close: ["site:2"] });
    expect(call({ op: "resume", id: "site:2" })).toEqual({ op: "resume", id: "site:2" });
    for (const id of ["", 7, null, "x".repeat(201)]) expect(call({ op: "resume", id })).toBeNull();
    for (const close of ["site:2", [""], [3], null]) expect(call({ op: "row", close })).toBeNull();
    expect(call({ op: "ask", why: "  Approve the\n passkey " })).toEqual({ op: "ask", why: "Approve the passkey" });
    expect(call({ op: "look", tab: 7 })).toEqual({ op: "look", tab: 7 });
    expect(call({ op: "look", tab: 0 })).toBeNull();
    expect(call({ op: "look" })).toBeNull();
    expect(call({ op: "click", tab: 7, target: "Sign in" })).toEqual({ op: "click", tab: 7, target: "Sign in" });
    expect(call({ op: "click", tab: 7, target: "" })).toBeNull();
    expect(call({ op: "fill", tab: 7, target: "Email", text: "" })).toEqual({ op: "fill", tab: 7, target: "Email", text: "" });
    expect(call({ op: "select", tab: 7, target: "Country", option: "France" })).toEqual({ op: "select", tab: 7, target: "Country", option: "France" });
    expect(call({ op: "select", tab: 7, target: "Country", option: "" })).toBeNull();
    expect(call({ op: "upload", tab: 7, target: "Browse", files: ["a.zip"] })).toEqual({ op: "upload", tab: 7, target: "Browse", files: ["a.zip"] });
    expect(call({ op: "upload", tab: 7, target: "Browse", files: [] })).toBeNull();
    expect(call({ op: "upload", tab: 7, target: "Browse", files: [7] })).toBeNull();
    expect(call({ op: "type", tab: 7, text: "" })).toBeNull();
    expect(call({ op: "key", tab: 7, key: "Enter" })).toEqual({ op: "key", tab: 7, key: "Enter" });
    expect(call({ op: "key", tab: 7, key: "F12" })).toBeNull();
    expect(call({ op: "scroll", tab: 7, by: 1e9 })).toEqual({ op: "scroll", tab: 7, by: 10_000 });
    expect(call({ op: "wait", tab: 7, ms: 1e9 })).toEqual({ op: "wait", tab: 7, ms: 60_000 });
    expect(call({ op: "wait", tab: 7, ms: 500, text: "Done" })).toEqual({ op: "wait", tab: 7, ms: 500, text: "Done" });
    expect(call({ op: "shot", tab: 7, name: "../../etc" })).toEqual({ op: "shot", tab: 7, name: "" });
    expect(call({ op: "shot", tab: 7, name: "after-login" })).toEqual({ op: "shot", tab: 7, name: "after-login" });
    expect(call({ op: "cdp", tab: 7, method: "Accessibility.getFullAXTree" })).toEqual({ op: "cdp", tab: 7, method: "Accessibility.getFullAXTree", params: {} });
    expect(call({ op: "cdp", tab: 7, method: "Network.getAllCookies; x" })).toBeNull();
    expect(call({ op: "eval", tab: 7 })).toBeNull();
    expect(readRunCall("{")).toBeNull();
    expect(readRunCall(42)).toBeNull();
  });

  it("a program names only the files its run was given", () => {
    const given = ["/home/o/a.zip", "/home/o/b.txt", "/tmp/b.txt"];
    expect(pickFiles(given, ["a.zip", "/tmp/b.txt"])).toEqual(["/home/o/a.zip", "/tmp/b.txt"]);
    for (const [has, name, says] of [[given, "/etc/passwd", "wasn't given"], [given, "../o/a.zip", "wasn't given"], [given, "b.txt", "2 files called"], [[], "a.zip", "given none"]] as const) {
      expect(() => pickFiles(has, [name]), name).toThrow(says);
    }
  });

  it("lets through no protocol command that reads cookies or storage, or wakes the runtime", () => {
    for (const m of ["Network.getAllCookies", "Network.getCookies", "Storage.getCookies", "Network.clearBrowserCookies", "Storage.clearDataForOrigin", "Runtime.enable", "Runtime.evaluate", "Browser.close", "Target.createTarget", "Page.navigate", "DOM.getOuterHTML"]) {
      expect(CDP_ALLOWED.has(m), m).toBe(false);
    }
    for (const m of CDP_TYPING) expect(CDP_ALLOWED.has(m)).toBe(true);
    expect(CDP_ALLOWED.has("Accessibility.getFullAXTree")).toBe(true);
  });
});

describe("the words a program runs in", () => {
  /** Run `program` as its page would, against a stand-in for its preload. */
  async function run(program: string, answer: (call: Record<string, unknown>) => unknown = () => ({ value: null })) {
    const calls: Record<string, unknown>[] = [];
    const logs: string[] = [];
    const bridge = {
      call: async (json: string) => {
        const c = JSON.parse(json) as Record<string, unknown>;
        calls.push(c);
        return JSON.stringify(answer(c));
      },
      log: (text: string) => logs.push(text),
    };
    const json = await (runInNewContext(wrapProgram(program), { window: { mafoldRun: bridge }, setTimeout }) as Promise<string>);
    return { outcome: readOutcome(json), calls, logs };
  }

  it("turns what the program does into calls, and hands back what it returned", async () => {
    let next = 40;
    const { outcome, calls, logs } = await run(
      `const tab = await browser.open("https://example.com");
       console.log("opened", tab.id, { n: 1 });
       await tab.click("Sign in");
       await tab.fill("Email", "a@b.c");
       await tab.select("Country", "France");
       await tab.key("Enter");
       await tab.wait("Welcome", { timeout: 2000 });
       await tab.wait(300);
       const seen = await tab.look();
       await sleep(1);
       return { id: tab.id, title: seen.title, same: (await browser.tabs())[0] === tab };`,
      (c) => {
        if (c.op === "open") return { value: (next += 1) };
        if (c.op === "look") return { value: { title: "Example" } };
        if (c.op === "tabs") return { value: [41] };
        return { value: null };
      },
    );
    expect(outcome).toEqual({ ok: true, value: { id: 41, title: "Example", same: true } });
    expect(logs).toEqual(['opened 41 {"n":1}']);
    expect(calls).toEqual([
      { op: "open", url: "https://example.com" },
      { op: "click", tab: 41, target: "Sign in" },
      { op: "fill", tab: 41, target: "Email", text: "a@b.c" },
      { op: "select", tab: 41, target: "Country", option: "France" },
      { op: "key", tab: 41, key: "Enter" },
      { op: "wait", tab: 41, text: "Welcome", ms: 2000 },
      { op: "wait", tab: 41, ms: 300 },
      { op: "look", tab: 41 },
      { op: "tabs" },
    ]);
    for (const c of calls) expect(readRunCall(JSON.stringify(c)), JSON.stringify(c)).not.toBeNull();
  });

  it("opens a tab into a tab stack by name", async () => {
    const { calls } = await run(`await browser.open("https://a.example/", { stack: "Tokyo flights" }); await browser.open("https://b.example/", {});`, () => ({ value: 1 }));
    expect(calls).toEqual([{ op: "open", url: "https://a.example/", stack: "Tokyo flights" }, { op: "open", url: "https://b.example/" }]);
  });

  // ops 12-22: an agent guessed `tab.scroll({y})` and `tab.evaluate`, and each
  // guess was a run of its own.
  it("says how a call is written when it isn't written so, and what there is", async () => {
    const by = async (program: string) => {
      const { calls } = await run(`const tab = await browser.open("https://a.example/"); await ${program};`, () => ({ value: 1 }));
      const json = JSON.stringify(calls[1]);
      expect(readRunCall(json), json).toBeNull();
      return callHelp(json);
    };
    expect(await by("tab.scroll({ y: 1200 })")).toContain("tab.scroll(1200) goes down");
    expect(await by('tab.key("Return")')).toContain("Enter");
    expect(await by('tab.goto("threads.com")')).toContain("https://");
    expect(callHelp('{"op":"constructor"}')).toBe("not a call the shell knows");
    expect(callHelp("{")).toBe("not a call the shell knows");
    expect(callHelp(JSON.stringify({ op: "type", tab: 1, text: "x".repeat(70_000) }))).toContain("characters at most");

    const guessed = await run(`const tab = await browser.open("https://a.example/"); await tab.evaluate(() => 1);`, () => ({ value: 1 }));
    const said = namesToo((guessed.outcome as { message: string }).message);
    expect(said).toContain("TypeError: tab.evaluate is not a function");
    expect(said).toContain("a tab has id, goto, look");
    // A slip of the program's own, not a guess at what there is.
    for (const own of ["TypeError: x.map is not a function", "TypeError: x.trim is not a function", "Error: no"]) expect(namesToo(own)).toBe(own);
    // What it says there is, is what there is.
    const has = await run(`const tab = await browser.open("https://a.example/"); return [Object.keys(tab), Object.keys(browser)];`, () => ({ value: 1 }));
    expect(has.outcome).toEqual({ ok: true, value: [TAB_NAMES, BROWSER_NAMES] });
  });

  it("takes a tab back by its id, or as browser.row() gave it", async () => {
    const { calls, outcome } = await run(`const [t] = await browser.row(); const a = await browser.resume(t); const b = await browser.resume("site:9"); return [a.id, b.id];`, (c) =>
      c.op === "row" ? { value: { tabs: [{ id: "site:4", kind: "site" }], closed: 0 } } : { value: c.id === "site:4" ? 12 : 13 },
    );
    expect(calls.slice(1)).toEqual([{ op: "resume", id: "site:4" }, { op: "resume", id: "site:9" }]);
    expect(outcome).toEqual({ ok: true, value: [12, 13] });
  });

  it("says which tabs the agent has open, its own only, and how to go on in one", () => {
    const tab = (n: number, more = {}) => ({ id: `site:${n}`, kind: "site" as const, url: `https://${n}.example/`, title: "", by: "opsdu:du", ...more });
    const said = leftOpen([tab(1), tab(2, { by: "ada:bot" }), tab(3, { by: undefined }), tab(4, { incognito: true }), tab(5)], "opsdu:du");
    expect(said).toContain("tabs you have open here (2): site:1 https://1.example/ · site:5 https://5.example/.");
    expect(said).toContain('browser.resume("site:5")');
    expect(leftOpen([tab(2, { by: "ada:bot" })], "opsdu:du")).toBe("");
    const many = leftOpen(Array.from({ length: 30 }, (_, i) => tab(i)), "opsdu:du");
    expect(many).toContain("(30)");
    expect(many.match(/https:/g)).toHaveLength(10);
  });

  it("calls an agent's own profile by its handle", () => {
    expect(ownProfileName("opsdu:claude-code")).toBe("claude-code");
    expect(ownProfileName("chatgpt")).toBe("chatgpt");
  });

  it("throws what the shell refused with its code, and hands back what the program threw", async () => {
    const refused = await run(
      `const tab = await browser.open("https://example.com");
       try { await tab.type("hunter2"); } catch (e) { return e.code + ": " + e.message; }`,
      (c) => (c.op === "open" ? { value: 3 } : { error: "password", message: "the keyboard is in a password field" }),
    );
    expect(refused.outcome).toEqual({ ok: true, value: "password: the keyboard is in a password field" });

    const threw = await run(`const tab = await browser.open("https://example.com"); await tab.click("Nope");`, (c) =>
      c.op === "open" ? { value: 3 } : { error: "missing", message: 'nothing in the page is called "Nope"' },
    );
    expect(threw.outcome).toMatchObject({ ok: false, code: "missing" });
    expect((threw.outcome as { message: string }).message).toContain('nothing in the page is called "Nope"');

    const plain = await run(`throw new TypeError("bad")`);
    expect(plain.outcome).toMatchObject({ ok: false });
    expect((plain.outcome as { message: string }).message).toContain("TypeError: bad");
  });

  it("hands back null for nothing, a string for what JSON can't hold, and clips a big value", async () => {
    expect((await run("")).outcome).toEqual({ ok: true, value: null });
    expect((await run("const a = {}; a.a = a; return a;")).outcome).toEqual({ ok: true, value: "[object Object]" });
    const big = (await run(`return "x".repeat(${MAX_VALUE + 10})`)).outcome as { ok: true; value: string };
    expect(big.value.length).toBe(MAX_VALUE);
  });

  it("finds a syntax error before anything runs, at the program's own line", () => {
    expect(syntaxError("const a = 1;\nreturn a;")).toBeNull();
    expect(syntaxError("await browser.open('https://example.com')")).toBeNull();
    expect(syntaxError("const a = 1;\nconst = 2;")).toMatch(/line 2\)$/);
  });

  it("reads a page's answer that isn't one as a failure", () => {
    expect(readOutcome(undefined)).toMatchObject({ ok: false });
    expect(readOutcome("{")).toMatchObject({ ok: false });
    expect(readOutcome('{"ok":true}')).toMatchObject({ ok: false });
  });
});

describe("the door", () => {
  // Windows has no Unix sockets here: a named pipe, and no file modes.
  const windows = process.platform === "win32";
  let door: Door | null = null;
  const sockets: Socket[] = [];
  afterEach(() => {
    for (const s of sockets.splice(0)) s.destroy();
    door?.close();
    door = null;
  });

  async function openDoor() {
    const root = mkdtempSync(join(tmpdir(), "mafold-door-test-"));
    const heard: Array<[DoorClient, unknown]> = [];
    const gone: DoorClient[] = [];
    door = new Door({ name: "browser", home: join(root, "home"), data: join(root, "data"), windows, app: "0.0.0-test", request: (c, r) => heard.push([c, r]), gone: (c) => gone.push(c) });
    await door.open();
    const key = JSON.parse(readFileSync(door.keyFile, "utf8")) as DoorKey;
    return { key, heard, gone, keyFile: door.keyFile };
  }

  /** A client: what it hears, line by line, and whether it was let go. */
  function knock(path: string) {
    const s = connect(path);
    sockets.push(s);
    const lines: unknown[] = [];
    let ended = false;
    let buf = "";
    s.on("data", (d) => {
      buf += d.toString();
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        lines.push(JSON.parse(buf.slice(0, nl)));
        buf = buf.slice(nl + 1);
      }
    });
    s.on("close", () => {
      ended = true;
    });
    s.on("error", () => {});
    return { s, lines, ended: () => ended, send: (o: unknown) => s.write(`${typeof o === "string" ? o : JSON.stringify(o)}\n`) };
  }

  it.skipIf(windows)("writes a key only the account can read, by a socket only it can open", async () => {
    const { key, keyFile } = await openDoor();
    expect(key).toMatchObject({ v: 1, pid: process.pid, app: "0.0.0-test" });
    expect(key.token).toMatch(/^[0-9a-f]{64}$/);
    expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    expect(statSync(key.socket).mode & 0o777).toBe(0o600);
    expect(statSync(join(key.socket, "..")).mode & 0o777).toBe(0o700);
  });

  it("lets in only who says hello with the key, then passes on what they ask", async () => {
    const { key, heard, gone } = await openDoor();
    const wrong = knock(key.socket);
    wrong.send({ op: "hello", v: 1, token: "b".repeat(64), agent: "opsdu:claude-code" });
    await expect.poll(() => wrong.ended()).toBe(true);
    expect(wrong.lines).toEqual([{ ev: "error", error: "hello" }]);

    const first = knock(key.socket);
    first.send({ op: "run", id: "1", program: "return 1" });
    await expect.poll(() => first.ended()).toBe(true);
    expect(heard).toEqual([]);

    const c = knock(key.socket);
    c.send({ op: "hello", v: 1, token: key.token, agent: "opsdu:claude-code" });
    await expect.poll(() => c.lines.length).toBe(1);
    expect(c.lines[0]).toEqual({ ev: "hello", v: 1, app: "0.0.0-test" });
    c.send({ op: "run", id: "7", program: "return 1" });
    c.send("not json");
    await expect.poll(() => heard.length).toBe(1);
    expect(heard[0][0].agent).toBe("opsdu:claude-code");
    expect(heard[0][1]).toEqual({ op: "run", id: "7", program: "return 1", files: [], profile: "default", timeout_ms: RUN_MS });
    await expect.poll(() => c.lines.length).toBe(2);
    expect(c.lines[1]).toEqual({ ev: "error", error: "frame" });

    c.s.end();
    await expect.poll(() => gone.length).toBe(1);
    expect(gone[0]).toBe(heard[0][0]);
    expect(gone[0].gone).toBe(true);
  });

  it("closes: everyone in goes, and the key with it", async () => {
    const { key, keyFile } = await openDoor();
    const c = knock(key.socket);
    c.send({ op: "hello", v: 1, token: key.token, agent: "opsdu:claude-code" });
    await expect.poll(() => c.lines.length).toBe(1);
    door!.close();
    await expect.poll(() => c.ended()).toBe(true);
    expect(() => statSync(keyFile)).toThrow();
    const late = knock(key.socket);
    await expect.poll(() => late.ended()).toBe(true);
  });
});
