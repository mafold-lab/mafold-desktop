// An agent's browser run without Electron (cap `browser-runs`): what the door
// hears and says, the calls a program makes and the rules on both, and the
// words the program is run in. door.ts, runner.ts, tabs.ts and pageApi.ts do
// the Electron part. Pure, so test/browserRuns.spec.ts covers it.

import { basename, isAbsolute } from "node:path";
import { Script } from "node:vm";

import { DEFAULT_PROFILE, SITE_AGENT_KEYS, type BrowserRowTab, type BrowserRunState, type SiteAgentKey } from "../../shared/desktopHost.generated";
import { readAgentName } from "../validate";
import { MAX_CALL } from "./channels";

/** What the door speaks. A client says which in its hello. */
export const DOOR_VERSION = 1;
/** The doors' keys, in the mafold home (door.ts): this one's, and the one for
 *  the computer's own apps (computerRuns/), which speaks the same frames. */
export const DOOR_FILES = { browser: "browser-door.json", computer: "computer-door.json" } as const;

/** The most one line may hold either way — a program in, a picture out. A
 *  longer one ends the connection. */
export const MAX_LINE = 8 * 1024 * 1024;
export const MAX_PROGRAM = 256 * 1024;
/** Runs at once on this computer, connections at once, tabs a run may have. */
export const MAX_RUNS = 3;
export const MAX_CLIENTS = 8;
export const MAX_TABS = 8;
/** Files a run may be given to hand to sites (`tab.upload`). */
export const MAX_FILES = 20;
/** How long a run may take: what the client asks for, between these. */
export const RUN_MS = 10 * 60_000;
export const MIN_RUN_MS = 1_000;
export const MAX_RUN_MS = 60 * 60_000;
/** How long a client has to say hello. */
export const HELLO_MS = 5_000;
/** What a run hands back: its value as JSON, its console. */
export const MAX_VALUE = 256 * 1024;
export const MAX_LOG = 1024 * 1024;
/** What one call hands the program at most: a page's words, a protocol answer. */
export const MAX_READ = 50_000;
export const MAX_ANSWER = 512 * 1024;
/** A `wait` at most, and a page's load. */
export const MAX_WAIT_MS = 60_000;
export const LOAD_MS = 30_000;
/** What a client may leave unread before it is let go. */
export const MAX_UNREAD = 32 * 1024 * 1024;

export type DoorRequest =
  | { op: "hello"; v: number; token: string; agent: string }
  | { op: "run"; id: string; program: string; profile: string; files: string[]; timeout_ms: number }
  | { op: "stop"; run: string };

/** Why a frame was refused (`error`), or a run ended without a value (`done`). */
export type DoorError = "hello" | "frame" | "busy" | "profile";
export type RunError = "denied" | "program" | "timeout" | "stopped" | "closed" | "crashed" | "failed";

export type DoorEvent =
  | { ev: "hello"; v: number; app: string }
  | { ev: "error"; error: DoorError; id?: string }
  | { ev: "run"; id: string; run: string; files: number }
  /** `settings`: a computer run waits for the macOS settings and has touched no
   *  app yet. If the app goes now, macOS restarts it for them, and the client
   *  hands the program over again once it is back. */
  | { ev: "state"; run: string; state: BrowserRunState; why?: string; settings?: true }
  | { ev: "log"; run: string; text: string }
  | { ev: "shot"; run: string; name: string; jpeg: string }
  | { ev: "done"; run: string; ok: true; value: unknown }
  | { ev: "done"; run: string; ok: false; error: RunError; message?: string };

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A client's own name for a run it asks for: echoed, never used. */
const CLIENT_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const TOKEN_RE = /^[0-9a-f]{64}$/;
/** Mafold's profiles, as `site-profiles` names them. */
const PROFILE_RE = /^p-[0-9a-f]{8}$/;
/** The profile that is the agent's own (`--profile own`): made here the first
 *  time it asks and the person says yes, named after it, signed in nowhere. */
export const OWN_PROFILE = "own";

/** How long a run may take, from what the client asked. */
export const runMs = (asked: unknown): number =>
  typeof asked === "number" && Number.isFinite(asked) ? Math.max(MIN_RUN_MS, Math.min(MAX_RUN_MS, Math.round(asked))) : RUN_MS;

/** The files a client gives its run: whole paths, each once; null for
 *  anything else. */
const filesOf = (v: unknown): string[] | null => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > MAX_FILES) return null;
  const ok = v.every((p): p is string => typeof p === "string" && p.length <= 4096 && !p.includes("\0") && isAbsolute(p));
  return ok ? [...new Set(v as string[])] : null;
};

/** The paths of the files a program names, among the run's: by whole path, or
 *  by name when one file has it. A program reaches no other file. */
export function pickFiles(given: readonly string[], names: readonly string[]): string[] {
  return names.map((name) => {
    if (given.includes(name)) return name;
    const called = given.filter((p) => basename(p) === name);
    if (called.length === 1) return called[0];
    if (called.length > 1) throw new RunCallError("missing", `the run has ${called.length} files called "${name}": say which by its whole path`);
    const has = given.length ? `it has ${given.map((p) => basename(p)).join(", ")}` : "it was given none";
    throw new RunCallError("missing", `the run wasn't given a file called "${name}" (${has}): name it when starting the run, --file <path>`);
  });
}

/** One frame a client sent, as the shape the door uses, or null. */
export function readDoorRequest(line: string): DoorRequest | null {
  let o: Record<string, unknown> | null;
  try {
    o = obj(JSON.parse(line));
  } catch {
    return null;
  }
  if (!o) return null;
  if (o.op === "hello") {
    const agent = readAgentName(o.agent);
    return typeof o.v === "number" && typeof o.token === "string" && TOKEN_RE.test(o.token) && agent ? { op: "hello", v: o.v, token: o.token, agent } : null;
  }
  if (o.op === "run") {
    const id = typeof o.id === "string" && CLIENT_ID_RE.test(o.id) ? o.id : null;
    const program = typeof o.program === "string" && o.program.trim() && o.program.length <= MAX_PROGRAM ? o.program : null;
    const profile = o.profile === undefined || o.profile === null ? DEFAULT_PROFILE : o.profile === DEFAULT_PROFILE || o.profile === OWN_PROFILE || (typeof o.profile === "string" && PROFILE_RE.test(o.profile)) ? o.profile : null;
    const files = filesOf(o.files);
    return id && program && profile && files ? { op: "run", id, program, profile, files, timeout_ms: runMs(o.timeout_ms) } : null;
  }
  if (o.op === "stop") return typeof o.run === "string" && ID_RE.test(o.run) ? { op: "stop", run: o.run } : null;
  return null;
}

/** An event as its line. Half an emoji (text cut in the middle of one, by a
 *  program or by a limit here) comes out of `JSON.stringify` as a lone `\ud83d`,
 *  which JavaScript reads back and the cli's reader refuses, the whole line
 *  with it: it goes as `\ufffd`, in a value and in a key. An escaped backslash
 *  is matched first, so text that spells `\ud83d` out stays as it is. */
export const eventLine = (ev: DoorEvent): string => `${JSON.stringify(ev).replace(/\\(?:\\|ud[89a-f][0-9a-f]{2})/g, (m) => (m === "\\\\" ? m : "\\ufffd"))}\n`;

/** Lines of a stream, a frame each. A line past `max` bytes is an error: the
 *  connection goes, rather than the shell holding all of it. */
export class LineReader {
  private parts: Buffer[] = [];
  private size = 0;

  constructor(private readonly max = MAX_LINE) {}

  /** The lines `chunk` finishes, or null once one is too long. */
  push(chunk: Buffer): string[] | null {
    const out: string[] = [];
    let from = 0;
    for (;;) {
      const nl = chunk.indexOf(10, from);
      if (nl < 0) break;
      const piece = chunk.subarray(from, nl);
      if (this.size + piece.length > this.max) return null;
      this.parts.push(piece);
      const line = Buffer.concat(this.parts).toString("utf8").replace(/\r$/, "");
      this.parts = [];
      this.size = 0;
      if (line) out.push(line);
      from = nl + 1;
    }
    const rest = chunk.subarray(from);
    if (this.size + rest.length > this.max) return null;
    if (rest.length) {
      this.parts.push(Buffer.from(rest));
      this.size += rest.length;
    }
    return out;
  }
}

// ── the program's calls ─────────────────────────────────────────────────────

export type RunCall =
  | { op: "open"; url: string; stack?: string }
  | { op: "resume"; id: string }
  | { op: "tabs" }
  | { op: "row"; close?: string[] }
  | { op: "ask"; why: string }
  | { op: "goto"; tab: number; url: string }
  | { op: "look"; tab: number }
  | { op: "click"; tab: number; target: string }
  | { op: "fill"; tab: number; target: string; text: string }
  | { op: "select"; tab: number; target: string; option: string }
  | { op: "upload"; tab: number; target: string; files: string[] }
  | { op: "type"; tab: number; text: string }
  | { op: "key"; tab: number; key: SiteAgentKey }
  | { op: "scroll"; tab: number; by: number }
  | { op: "wait"; tab: number; ms: number; text?: string }
  | { op: "read"; tab: number }
  | { op: "shot"; tab: number; name: string }
  | { op: "cdp"; tab: number; method: string; params: Record<string, unknown> }
  | { op: "close"; tab: number };

/** Why a call didn't do what it was asked: the program sees it as the error's
 *  `code`. `password`: the keyboard is in a password field, or the thing is
 *  one. `mafold`: a mafold.com page signed in as the person (`site-signin`).
 *  `refused`: not an address a tab may go to, or a protocol command off the
 *  list. `missing`: nothing in the page is called that, or the
 *  run has no such file. `closed`: the tab
 *  went. `denied`: the person said no (a computer run's app). `tabs`: it has as many tabs as a run may. `tab`: the page didn't
 *  give it one. `ended`: the run is over. */
export type CallError = "call" | "denied" | "declined" | "password" | "mafold" | "refused" | "missing" | "closed" | "tabs" | "tab" | "ended" | "failed";

export class RunCallError extends Error {
  constructor(
    readonly code: CallError,
    message?: string,
  ) {
    super(message ?? code);
  }
}

/** The most one `type` or `fill` may write. */
export const MAX_TEXT = 10_000;
const MAX_TARGET = 200;
const MAX_URL = 2048;

const url = (v: unknown): string | null => {
  if (typeof v !== "string" || v.length > MAX_URL) return null;
  try {
    const u = new URL(v);
    // One of ours goes as it was written: place.ts reads it.
    if (u.protocol === "mafold:") return v.trim();
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
};
const tabId = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);
const words = (v: unknown, max: number): string | null => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);
/** The most tabs one call closes: more than the app holds. */
const MAX_CLOSE = 500;
const rowId = (v: unknown): string | null => words(v, 200);
/** A tab stack's name, one line, as long as a stack's may be (client-shared
 *  chatStacks `STACK_TITLE_MAX`); "" for none. */
const stackName = (v: unknown): string => (typeof v === "string" ? v.slice(0, 1000).replace(/\s+/g, " ").trim().slice(0, 64).trim() : "");
const shotName = (v: unknown): string => (typeof v === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(v) ? v : "");

/** One call of the program's, as JSON from its page, or null. */
export function readRunCall(json: unknown): RunCall | null {
  if (typeof json !== "string" || json.length > MAX_CALL) return null;
  let o: Record<string, unknown> | null;
  try {
    o = obj(JSON.parse(json));
  } catch {
    return null;
  }
  if (!o) return null;
  if (o.op === "open") {
    const u = url(o.url);
    const stack = stackName(o.stack);
    return u ? { op: "open", url: u, ...(stack ? { stack } : {}) } : null;
  }
  if (o.op === "resume") {
    const id = rowId(o.id);
    return id ? { op: "resume", id } : null;
  }
  if (o.op === "tabs") return { op: "tabs" };
  if (o.op === "row") {
    if (o.close === undefined) return { op: "row" };
    const ids = Array.isArray(o.close) && o.close.length <= MAX_CLOSE && o.close.every((id) => rowId(id) !== null);
    return ids ? { op: "row", close: o.close as string[] } : null;
  }
  if (o.op === "ask") return { op: "ask", why: (typeof o.why === "string" ? o.why : "").replace(/\s+/g, " ").trim().slice(0, 200) };
  const tab = tabId(o.tab);
  if (!tab) return null;
  switch (o.op) {
    case "goto": {
      const u = url(o.url);
      return u ? { op: "goto", tab, url: u } : null;
    }
    case "look":
    case "read":
    case "close":
      return { op: o.op, tab };
    case "click": {
      const target = words(o.target, MAX_TARGET);
      return target ? { op: "click", tab, target } : null;
    }
    case "fill": {
      const target = words(o.target, MAX_TARGET);
      const text = typeof o.text === "string" && o.text.length <= MAX_TEXT ? o.text : null;
      return target && text !== null ? { op: "fill", tab, target, text } : null;
    }
    case "select": {
      const target = words(o.target, MAX_TARGET);
      const option = words(o.option, MAX_TARGET);
      return target && option ? { op: "select", tab, target, option } : null;
    }
    case "upload": {
      const target = words(o.target, MAX_TARGET);
      const files = Array.isArray(o.files) && o.files.length > 0 && o.files.length <= MAX_FILES && o.files.every((f) => words(f, 4096) !== null) ? (o.files as string[]) : null;
      return target && files ? { op: "upload", tab, target, files } : null;
    }
    case "type": {
      const text = words(o.text, MAX_TEXT);
      return text ? { op: "type", tab, text } : null;
    }
    case "key":
      return typeof o.key === "string" && (SITE_AGENT_KEYS as readonly string[]).includes(o.key) ? { op: "key", tab, key: o.key as SiteAgentKey } : null;
    case "scroll":
      return typeof o.by === "number" && Number.isFinite(o.by) ? { op: "scroll", tab, by: Math.max(-10_000, Math.min(10_000, Math.round(o.by))) } : null;
    case "wait": {
      const ms = typeof o.ms === "number" && Number.isFinite(o.ms) ? Math.max(0, Math.min(MAX_WAIT_MS, Math.round(o.ms))) : null;
      if (ms === null) return null;
      if (o.text === undefined) return { op: "wait", tab, ms };
      const text = words(o.text, MAX_TARGET);
      return text ? { op: "wait", tab, ms, text } : null;
    }
    case "shot":
      return { op: "shot", tab, name: shotName(o.name) };
    case "cdp": {
      const params = o.params === undefined ? {} : obj(o.params);
      return typeof o.method === "string" && /^[A-Za-z]+\.[A-Za-z]+$/.test(o.method) && params ? { op: "cdp", tab, method: o.method, params } : null;
    }
    default:
      return null;
  }
}

/** How each call is written: what a program hears for one that isn't. */
const USAGE: Partial<Record<string, string>> = {
  open: 'browser.open(url, {stack: "name"}) takes a whole address, https://, http:// or mafold://',
  resume: "browser.resume(id) takes the id of a tab you left open, from browser.row()",
  row: "browser.close(tabs) takes tabs from browser.row(), or their ids",
  goto: "tab.goto(url) takes a whole address, https://, http:// or mafold://",
  click: `tab.click(target) takes a ref from tab.look() ("e12") or the words on the thing, ${MAX_TARGET} characters at most`,
  fill: `tab.fill(target, text) takes a ref from tab.look() or the field's words, and ${MAX_TEXT} characters at most`,
  select: `tab.select(target, option) takes a ref from tab.look() or the list's words, and the option's words or value, ${MAX_TARGET} characters at most`,
  upload: 'tab.upload(target, file) takes a ref from tab.look() or the words on the thing, and the name of a file the run was given ("a.zip"), or a list of them',
  type: `tab.type(text) takes 1 to ${MAX_TEXT} characters`,
  key: `tab.key(name) takes one of ${SITE_AGENT_KEYS.join(", ")}`,
  scroll: "tab.scroll(by) takes a number of pixels: tab.scroll(1200) goes down, tab.scroll(-1200) up",
  wait: 'tab.wait(ms) takes milliseconds; tab.wait("words", {timeout: ms}) waits for the page to say them',
  cdp: "tab.cdp(method, params) takes a protocol method's name and an object",
};

/** What to say of a call `readRunCall` didn't take. */
export function callHelp(json: unknown): string {
  if (typeof json === "string" && json.length > MAX_CALL) return `one call is ${MAX_CALL} characters at most`;
  try {
    const op = obj(JSON.parse(String(json)))?.op;
    return (typeof op === "string" && Object.hasOwn(USAGE, op) && USAGE[op]) || "not a call the shell knows";
  } catch {
    return "not a call the shell knows";
  }
}

/** What a program has (`PRELUDE`). */
export const BROWSER_NAMES = ["open", "resume", "tabs", "row", "close", "ask"] as const;
export const TAB_NAMES = ["id", "goto", "look", "click", "fill", "select", "upload", "type", "key", "scroll", "wait", "read", "shot", "cdp", "close"] as const;

/** What a program threw, with what there is when it called something there
 *  isn't (ops 12-22: `tab.evaluate`, then `Object.keys(tab)` to find out). */
export function namesToo(message: string): string {
  const missed = /^TypeError: [\w$.]+\.([\w$]+) is not a function/.exec(message)?.[1];
  if (!missed || missed in Array.prototype || missed in String.prototype) return message;
  return `${message}\n(a tab has ${TAB_NAMES.join(", ")}; browser has ${BROWSER_NAMES.join(", ")})`;
}

/** The tabs an agent has open once its run leaves one, in one line of its log:
 *  how the next takes one back, and how they go. "" when there are none. */
export function leftOpen(tabs: readonly BrowserRowTab[], agent: string): string {
  const mine = tabs.filter((t) => t.by === agent && t.kind === "site" && !t.incognito);
  if (!mine.length) return "";
  const said = mine.slice(-MAX_LEFT).map((t) => `${t.id} ${t.url.slice(0, 120)}`);
  return (
    `tabs you have open here (${mine.length}): ${said.join(" · ")}. ` +
    `Next time browser.resume(${JSON.stringify(mine[mine.length - 1].id)}) takes one back as it is, rather than opening another; browser.close([ids]) closes what you are done with.`
  );
}
const MAX_LEFT = 10;

/** What a program may send a tab through the DevTools protocol (the shell's
 *  own, inside the app: no port): the accessibility tree, the page's layout,
 *  and input as a person gives it. Nothing that reads or clears cookies or
 *  storage, nothing past the tab (`Browser.*`, `Target.*`, `Storage.*`,
 *  `Network.*` — ego lite's #303, #315, #319), and never `Runtime.enable`:
 *  sites can tell it's on. Typing (`CDP_TYPING`) is refused in a password
 *  field, as `type` is. */
export const CDP_ALLOWED: ReadonlySet<string> = new Set([
  "Accessibility.getFullAXTree",
  "Accessibility.getPartialAXTree",
  "Accessibility.queryAXTree",
  "Accessibility.getChildAXNodes",
  "Page.getLayoutMetrics",
  "Input.dispatchMouseEvent",
  "Input.dispatchKeyEvent",
  "Input.insertText",
  "Input.dispatchTouchEvent",
]);
export const CDP_TYPING: ReadonlySet<string> = new Set(["Input.dispatchKeyEvent", "Input.insertText"]);

export interface KeySent {
  type: "keyDown" | "keyUp" | "char";
  keyCode: string;
  modifiers: Array<"alt" | "control" | "meta" | "shift">;
}

/** `Input.dispatchKeyEvent` as Electron sends it to one tab: the protocol's
 *  own goes to whatever has the window's keyboard, the box the person is
 *  typing in (12-26). Null when it names no key. */
export function keysSent(params: Record<string, unknown>, codes: Readonly<Record<string, string>>): KeySent[] | null {
  const said = (k: string) => (typeof params[k] === "string" ? (params[k] as string) : "");
  const bits = typeof params.modifiers === "number" ? params.modifiers : 0;
  const modifiers = (["alt", "control", "meta", "shift"] as const).filter((_, i) => bits & (1 << i));
  const key = said("key") || said("code").replace(/^(Key|Digit)/, "") || said("text");
  const keyCode = key === " " ? "Space" : (codes[key] ?? key);
  const text = said("text");
  const typed: KeySent[] = text ? [{ type: "char", keyCode: text, modifiers }] : [];
  if (params.type === "char") return typed.length ? typed : null;
  if (!keyCode) return null;
  if (params.type === "keyUp") return [{ type: "keyUp", keyCode, modifiers }];
  return [{ type: "keyDown", keyCode, modifiers }, ...(params.type === "keyDown" ? typed : [])];
}

/** How a program ended, as its page says (`wrapProgram`): its value — past
 *  `MAX_VALUE` characters of JSON, those characters as a string — or what it
 *  threw. */
export type Outcome = { ok: true; value: unknown } | { ok: false; message: string; code?: string };

export function readOutcome(json: unknown): Outcome {
  if (typeof json !== "string") return { ok: false, message: "the program's page said nothing" };
  let said: unknown;
  try {
    said = JSON.parse(json);
  } catch {
    return { ok: false, message: "the program's page said something else" };
  }
  if (!Array.isArray(said) || said.length !== 2) return { ok: false, message: "the program's page said something else" };
  if (said[0] === true) {
    const value = JSON.stringify(said[1] ?? null);
    return { ok: true, value: value.length > MAX_VALUE ? value.slice(0, MAX_VALUE) : (said[1] ?? null) };
  }
  const e = obj(said[1]) ?? {};
  const message = (typeof e.stack === "string" && e.stack ? e.stack : typeof e.message === "string" ? e.message : "it threw").slice(0, 4000);
  return typeof e.code === "string" && e.code ? { ok: false, message, code: e.code.slice(0, 40) } : { ok: false, message };
}

/** What's wrong with a program as JavaScript, at its own line and column, or
 *  null. Only read here, never run: it runs in its page (runner.ts). */
export function syntaxError(program: string, wrap: (program: string) => string = wrapProgram): string | null {
  try {
    new Script(wrap(program), { filename: "program.js", lineOffset: -1 });
    return null;
  } catch (err) {
    if (!(err instanceof SyntaxError)) return null;
    const at = /program\.js:(\d+)/.exec(String(err.stack));
    return `${err.message}${at ? ` (line ${at[1]})` : ""}`;
  }
}

/** What an agent's own profile is called: its handle, without its owner's. */
export const ownProfileName = (agent: string): string => agent.slice(agent.indexOf(":") + 1);

/** Who may use the browser, where: one answer per agent and profile. */
export const grantKey = (agent: string, profile: string): string => `${agent}\n${profile}`;

// ── the words the program runs in ───────────────────────────────────────────

/** What every program's page starts from: `call` (a refused one throws an
 *  Error with its `code`), `console` and `sleep`. */
export const PRELUDE_BASE = `  const bridge = window.mafoldRun;
  const call = async (op, args) => {
    const answer = JSON.parse(await bridge.call(JSON.stringify(Object.assign({ op }, args))));
    if (answer.error) {
      const e = new Error(answer.message || answer.error);
      e.code = answer.error;
      throw e;
    }
    return answer.value;
  };
  const text = (v) => {
    if (typeof v === "string") return v;
    if (v instanceof Error) return String(v.stack || v);
    try { return JSON.stringify(v); } catch { return String(v); }
  };
  const say = (...a) => bridge.log(a.map(text).join(" "));
  const console = Object.freeze({ log: say, info: say, warn: say, error: say, debug: say });
  const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));`;

/** What a program has, in its own page: `browser` (`open`, `resume`, `tabs`,
 *  `row`, `close`, `ask`), a tab for each it opened or took back (`goto`, `look`, `click`, `fill`, `select`, `upload`, `type`,
 *  `key`, `scroll`, `wait`, `read`, `shot`, `cdp`, `close`), `console` and `sleep`.
 *  Every call goes out through the preload's `mafoldRun` as JSON, and a call
 *  the shell refused throws an Error with its `code` (`CallError`). */
export const PRELUDE = `(() => {
${PRELUDE_BASE}
  const made = new Map();
  const tab = (id) => {
    if (made.has(id)) return made.get(id);
    const on = (op, args) => call(op, Object.assign({ tab: id }, args));
    const t = Object.freeze({
      id,
      goto: (url) => on("goto", { url: String(url) }),
      look: () => on("look"),
      click: (target) => on("click", { target: String(target) }),
      fill: (target, value) => on("fill", { target: String(target), text: String(value) }),
      select: (target, option) => on("select", { target: String(target), option: String(option) }),
      upload: (target, files) => on("upload", { target: String(target), files: (Array.isArray(files) ? files : [files]).map(String) }),
      type: (value) => on("type", { text: String(value) }),
      key: (name) => on("key", { key: String(name) }),
      scroll: (by = 600) => on("scroll", { by: Number(by) }),
      wait: (what, opts) => typeof what === "number" ? on("wait", { ms: what }) : on("wait", { text: String(what), ms: Number((opts && opts.timeout) || 10000) }),
      read: () => on("read"),
      shot: (name) => on("shot", name === undefined ? {} : { name: String(name) }),
      cdp: (method, params) => on("cdp", { method: String(method), params: params || {} }),
      close: () => on("close"),
    });
    made.set(id, t);
    return t;
  };
  const idOf = (t) => String(t && t.id !== undefined ? t.id : t);
  const browser = Object.freeze({
    open: async (url, opts) => tab(await call("open", Object.assign({ url: String(url) }, opts && opts.stack ? { stack: String(opts.stack) } : null))),
    resume: async (what) => tab(await call("resume", { id: idOf(what) })),
    tabs: async () => (await call("tabs")).map(tab),
    row: async () => (await call("row")).tabs,
    close: async (what) => (await call("row", { close: [].concat(what).map(idOf) })).closed,
    ask: (why) => call("ask", { why: String(why) }),
  });
  return { browser, console, sleep };
})()`;

/** The program as its page runs it: an async function given the prelude's
 *  names. What comes back is JSON either way (`readOutcome`): `[true, value]`,
 *  or `[false, what it threw]`. */
export const wrapProgram = (program: string): string => wrapWith("browser, console, sleep", PRELUDE, program);

export const wrapWith = (names: string, prelude: string, program: string): string =>
  `(async ({ ${names} }) => {\n${program}\n})(${prelude}).then(
  (v) => { try { return JSON.stringify([true, v === undefined ? null : v]); } catch { return JSON.stringify([true, String(v)]); } },
  (e) => JSON.stringify([false, { message: String((e && e.message) || e), stack: String((e && e.stack) || ""), code: (e && typeof e.code === "string" && e.code) || null }]))`;
