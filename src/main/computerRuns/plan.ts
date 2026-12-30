// An agent's computer run without Electron (cap `computer-runs`): the calls a
// program makes, which apps it may use, what the driver is asked for each
// call and what of its answer the program sees. driver.ts, bar.ts, access.ts
// and index.ts do the rest. Pure, so test/computerRuns.spec.ts covers it.

import { MAX_CALL } from "../browserRuns/channels";
import { MAX_READ, PRELUDE_BASE, RunCallError, wrapWith } from "../browserRuns/plan";
import type { ScreenWant } from "./screens";

/** With only the driver's screen; with this app's own, hidden.ts `MAX_SCREENS`. */
export const MAX_COMPUTER_RUNS = 1;
/** Apps a run may have open. */
export const MAX_APPS = 8;
/** What a `type` or a `fill` takes at most, and a `click`'s words. */
export const MAX_TEXT = 20_000;
export const MAX_TARGET = 300;
/** What a look lists at most. */
export const MAX_ITEMS = 600;

// ── which apps ──────────────────────────────────────────────────────────────

/** An app of this computer, as the driver lists it. */
export interface AppInfo {
  /** The bundle id; "" where it has none. */
  id: string;
  name: string;
  running: boolean;
  /** 0 while it isn't running. */
  pid: number;
  /** The one the person is in now. */
  front?: true;
}

/** `no`: never. `look`: seen, not touched. `yes`: once the person said so. */
export type AppRule = "no" | "look" | "yes";

/** Never, whatever the person answered: where the passwords are, where this
 *  computer asks its owner for a yes, and Mafold itself — an agent that could
 *  press Mafold's own buttons would answer for them. A name ending in `.` is
 *  every id that starts with it. */
const NEVER: readonly string[] = [
  "com.mafold.",
  "com.trycua.",
  // password managers
  "com.apple.passwords",
  "com.apple.keychainaccess",
  "com.1password.",
  "com.agilebits.",
  "com.bitwarden.",
  "com.lastpass.",
  "com.dashlane.",
  "org.keepassxc.",
  "in.sinew.",
  "com.callpod.",
  "com.keepersecurity.",
  "me.proton.pass.",
  "com.nordpass.",
  "com.nordsec.nordpass",
  "com.markmcguill.strongbox",
  "com.roboform.",
  // the system's own questions, and its settings
  "com.apple.systempreferences",
  "com.apple.securityagent",
  "com.apple.localauthentication.",
  "com.apple.loginwindow",
  "com.apple.usernotificationcenter",
  "com.apple.accessibility.",
  "com.apple.installer",
];

/** Seen and not touched: what is typed there runs, as the person, past every
 *  other limit here. */
const LOOK: readonly string[] = [
  "com.apple.terminal",
  "com.apple.scripteditor2",
  "com.apple.automator",
  "com.googlecode.iterm2",
  "com.mitchellh.ghostty",
  "com.github.wez.wezterm",
  "co.zeit.hyper",
  "dev.warp.",
  "io.alacritty",
  "org.alacritty",
  "net.kovidgoyal.kitty",
  "org.tabby",
];

const listed = (list: readonly string[], id: string): boolean => list.some((x) => (x.endsWith(".") ? id.startsWith(x) : id === x || id.startsWith(`${x}.`)));

/** What an agent may do in an app at all. One with no id is nothing anyone
 *  can be asked about: never. */
export function appRule(id: string): AppRule {
  const i = id.toLowerCase();
  if (!i || listed(NEVER, i)) return "no";
  return listed(LOOK, i) ? "look" : "yes";
}

const plain = (s: string): string => s.normalize("NFKC").trim().toLowerCase().replace(/\.app$/, "");

/** The app a program means: by id, then by name, then by the start of one
 *  name only. */
export function pickApp(apps: readonly AppInfo[], what: string): AppInfo {
  const w = plain(what);
  const known = apps.filter((a) => a.id);
  const exact = known.find((a) => a.id.toLowerCase() === w) ?? known.find((a) => plain(a.name) === w && a.running) ?? known.find((a) => plain(a.name) === w);
  if (exact) return exact;
  const near = known.filter((a) => plain(a.name).includes(w));
  if (near.length === 1) return near[0];
  const names = [...new Set(near.map((a) => `${a.name} (${a.id})`))].slice(0, 8);
  throw new RunCallError("missing", `no app here is called "${what}"${names.length ? `: do you mean ${names.join(", ")}?` : ": computer.apps() lists them"}`);
}

/** The driver's `list_apps`, as the apps it means. */
export function readApps(v: unknown): AppInfo[] {
  const apps = obj(v)?.apps;
  if (!Array.isArray(apps)) return [];
  const byId = new Map<string, AppInfo>();
  for (const x of apps) {
    const a = obj(x);
    if (!a || typeof a.name !== "string" || typeof a.bundle_id !== "string" || !a.bundle_id) continue;
    const was = byId.get(a.bundle_id);
    byId.set(a.bundle_id, { id: a.bundle_id, name: was?.name ?? a.name.slice(0, 120), running: a.running === true || !!was?.running, pid: a.running === true && typeof a.pid === "number" && a.pid > 0 ? a.pid : (was?.pid ?? 0), ...(a.active === true || was?.front ? { front: true as const } : null) });
  }
  return [...byId.values()];
}

// ── windows ─────────────────────────────────────────────────────────────────

export interface AppWindow {
  id: number;
  pid: number;
  title: string;
  /** Where on the screen. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Shown now: not minimised, on this desktop. */
  shown: boolean;
  /** Higher is nearer the front. */
  /** On another desktop (Space) of theirs: open, though not on the screen. */
  away: boolean;
  z: number;
}

/** The driver's windows, front first, without the slivers apps keep around. */
export function readWindows(v: unknown): AppWindow[] {
  const list = obj(v)?.windows;
  if (!Array.isArray(list)) return [];
  const out: AppWindow[] = [];
  for (const x of list) {
    const w = obj(x);
    const b = obj(w?.bounds);
    if (!w || !b || typeof w.window_id !== "number" || typeof w.pid !== "number") continue;
    const [ww, wh] = [Number(b.width) || 0, Number(b.height) || 0];
    if (ww < 40 || wh < 40) continue;
    out.push({ id: w.window_id, pid: w.pid, title: typeof w.title === "string" ? w.title.slice(0, 300) : "", x: Number(b.x) || 0, y: Number(b.y) || 0, w: Math.round(ww), h: Math.round(wh), shown: w.is_on_screen !== false, away: w.on_current_space === false, z: Number(w.z_index) || 0 });
  }
  return out.sort((a, b) => Number(b.shown) - Number(a.shown) || b.z - a.z);
}

/** Lower than this, a window is a strip an app floats over the rest (WeChat's
 *  is 240×51), never the one a program means without naming it. */
const STRIP_H = 80;

/** Whether an app has a window to work in as it is. */
export const hasWindow = (windows: readonly AppWindow[]): boolean => windows.some((w) => (w.shown || w.away) && w.h >= STRIP_H);

/** The app the person goes on in when an agent takes the one they are in: the
 *  frontmost other window on their screen. Never one of an app an agent has
 *  (`lent`), or of the driver's. */
export function nextFront(apps: readonly AppInfo[], windows: readonly AppWindow[], lent: ReadonlySet<string>): AppWindow | null {
  const theirs = new Set(apps.filter((a) => a.pid && !lent.has(a.id) && !a.id.startsWith("com.trycua.")).map((a) => a.pid));
  return windows.find((x) => x.shown && !x.away && x.h >= STRIP_H && theirs.has(x.pid)) ?? null;
}

/** The window a call means: the one it named, or the front one. */
export function pickWindow(windows: readonly AppWindow[], id: number | undefined, app: string): AppWindow {
  if (id !== undefined) {
    const w = windows.find((x) => x.id === id);
    if (!w) throw new RunCallError("missing", `${app} has no window ${id}: app.windows() lists them`);
    return w;
  }
  if (!windows.length) throw new RunCallError("missing", `${app} has no window open`);
  const shown = windows.filter((w) => w.shown);
  return (shown.length ? shown : windows).find((w) => w.h >= STRIP_H) ?? windows[0];
}

// ── the program's calls ─────────────────────────────────────────────────────

/** A thing in a window: a ref of the last look, its words, or a point of the
 *  last picture. */
export type Target = { ref: string } | { words: string } | { x: number; y: number };

interface InApp {
  app: string;
  window?: number;
}
/** `front`: the window comes to the front for it, and goes back after. */
interface Act extends InApp {
  front?: true;
}

export type ComputerCall =
  | { op: "apps" }
  | { op: "screen"; on: ScreenWant }
  | { op: "open"; name: string }
  | { op: "ask"; why: string }
  | ({ op: "windows" } & InApp)
  | ({ op: "look"; find?: string } & InApp)
  | ({ op: "shot"; name: string } & InApp)
  | ({ op: "click"; target: Target; count: number; button: "left" | "right" } & Act)
  | ({ op: "type"; text: string; at?: Target } & Act)
  | ({ op: "fill"; target: Target; text: string } & Act)
  | ({ op: "key"; keys: string[]; at?: Target } & Act)
  | ({ op: "scroll"; by: number; at?: Target } & Act);

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const words = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null);

function readTarget(v: unknown): Target | null {
  if (typeof v === "string") return /^e\d{1,5}$/.test(v) ? { ref: v } : v.trim() && v.length <= MAX_TARGET ? { words: v.trim() } : null;
  const o = obj(v);
  const ok = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n < 20_000;
  if (o && typeof o.ref === "string") return readTarget(o.ref);
  return o && ok(o.x) && ok(o.y) ? { x: Math.round(o.x), y: Math.round(o.y) } : null;
}

/** The modifiers, and the keys that go by another name in the driver. */
const MODS: Record<string, string> = { cmd: "cmd", command: "cmd", meta: "cmd", ctrl: "ctrl", control: "ctrl", alt: "option", option: "option", shift: "shift", fn: "fn" };
const KEYS: Record<string, string> = {
  enter: "return", return: "return", tab: "tab", esc: "escape", escape: "escape", space: "space", backspace: "delete", delete: "delete",
  arrowup: "up", arrowdown: "down", arrowleft: "left", arrowright: "right", up: "up", down: "down", left: "left", right: "right",
  home: "home", end: "end", pageup: "pageup", pagedown: "pagedown",
};

/** `"cmd+shift+s"` as the driver's keys, modifiers first; null for none it has. */
export function readKeys(v: unknown): string[] | null {
  if (typeof v !== "string" || v.length > 40) return null;
  const parts = v === "+" ? ["+"] : v.replace(/\+\+$/, "+plus").split("+").map((p) => p.trim());
  const last = parts.pop() ?? "";
  const mods = parts.map((p) => MODS[p.toLowerCase()]);
  const low = last.toLowerCase();
  const key = KEYS[low] ?? (low === "plus" ? "+" : /^f([1-9]|1[0-2])$/.test(low) || /^[\x21-\x7e]$/.test(low) ? low : null);
  return key && mods.every(Boolean) && new Set(mods).size === mods.length ? [...mods, key] : null;
}

/** One call, clipped to what the shell takes, or null. */
export function readComputerCall(json: unknown): ComputerCall | null {
  if (typeof json !== "string" || json.length > MAX_CALL) return null;
  let o: Record<string, unknown> | null;
  try {
    o = obj(JSON.parse(json));
  } catch {
    return null;
  }
  if (!o) return null;
  if (o.op === "apps") return { op: "apps" };
  if (o.op === "screen") return o.on === "hidden" || (typeof o.on === "number" && Number.isInteger(o.on) && o.on >= 2 && o.on <= 9) ? { op: "screen", on: o.on } : null;
  if (o.op === "open") {
    const name = words(o.name, 200);
    return name ? { op: "open", name } : null;
  }
  if (o.op === "ask") return { op: "ask", why: typeof o.why === "string" ? o.why.replace(/\s+/g, " ").trim().slice(0, 200) : "" };
  const app = words(o.app, 200);
  if (!app) return null;
  const window = o.window === undefined || o.window === null ? undefined : typeof o.window === "number" && Number.isInteger(o.window) && o.window >= 0 ? o.window : null;
  if (window === null) return null;
  const at = o.at === undefined || o.at === null ? undefined : readTarget(o.at);
  if (at === null) return null;
  const inApp: InApp = window === undefined ? { app } : { app, window };
  const act: Act = o.front === true ? { ...inApp, front: true } : inApp;
  const aim = at ? { at } : null;
  switch (o.op) {
    case "windows":
      return { op: "windows", ...inApp };
    case "look": {
      const find = o.find === undefined ? "" : words(o.find, MAX_TARGET);
      return find === null ? null : { op: "look", ...inApp, ...(find ? { find } : null) };
    }
    case "shot":
      return { op: "shot", ...inApp, name: typeof o.name === "string" ? o.name.replace(/[^\p{L}\p{N}._ -]/gu, "").trim().slice(0, 80) : "" };
    case "click": {
      const target = readTarget(o.target);
      const count = o.count === undefined ? 1 : o.count;
      return target && (count === 1 || count === 2 || count === 3) && (o.button === undefined || o.button === "left" || o.button === "right")
        ? { op: "click", ...act, target, count, button: o.button === "right" ? "right" : "left" }
        : null;
    }
    case "type":
      return typeof o.text === "string" && o.text && o.text.length <= MAX_TEXT ? { op: "type", ...act, text: o.text, ...aim } : null;
    case "fill": {
      const target = readTarget(o.target);
      return target && typeof o.text === "string" && o.text.length <= MAX_TEXT ? { op: "fill", ...act, target, text: o.text } : null;
    }
    case "key": {
      const keys = readKeys(o.key);
      return keys ? { op: "key", ...act, keys, ...aim } : null;
    }
    case "scroll":
      return typeof o.by === "number" && Number.isFinite(o.by) && Math.round(o.by) !== 0 ? { op: "scroll", ...act, by: Math.max(-50, Math.min(50, Math.round(o.by))), ...aim } : null;
    default:
      return null;
  }
}

/** How each call is written: what a program hears for one that isn't. */
const USAGE: Partial<Record<string, string>> = {
  screen: 'computer.screen(where), before the first computer.open: "hidden" (as without it: a screen of your own), 2 or 3 (that monitor of your owner\'s)',
  open: 'computer.open(name) takes an app\'s name or its bundle id: computer.open("Notes")',
  look: 'app.look({find: "words", window: id}) — both can be left out',
  click: `app.click(target, {count: 1–3, button: "right", front: true}): target is a ref from app.look() ("e12"), the words on the thing, or a point of the last picture, {x, y}`,
  type: `app.type(text, {at: target}) takes 1 to ${MAX_TEXT} characters`,
  fill: `app.fill(target, text) takes a ref from app.look() or the field's words, and ${MAX_TEXT} characters at most`,
  key: 'app.key("Enter"), app.key("cmd+s"): cmd, ctrl, option, shift, fn, then one key (a letter, a digit, Enter, Tab, Escape, Space, Backspace, an arrow, Home, End, PageUp, PageDown, F1–F12)',
  scroll: "app.scroll(by, {at: target}) takes a number of notches: 5 goes down, -5 up",
};

export function computerCallHelp(json: unknown): string {
  if (typeof json === "string" && json.length > MAX_CALL) return `one call is ${MAX_CALL} characters at most`;
  try {
    const op = obj(JSON.parse(String(json)))?.op;
    return (typeof op === "string" && Object.hasOwn(USAGE, op) && USAGE[op]) || "not a call the shell knows";
  } catch {
    return "not a call the shell knows";
  }
}

// ── what the driver answers ─────────────────────────────────────────────────

export interface Picture {
  jpeg: string;
  w: number;
  h: number;
}

/** One answer of the driver's: what it says, its data, and its picture. */
export interface Answer {
  text: string;
  data: Record<string, unknown>;
  picture: string | null;
}

/** The line the driver's socket sent back. A tool that refused is a call that
 *  failed, in the driver's own words: they say what to do instead. */
export function readAnswer(line: string): Answer {
  let o: Record<string, unknown> | null = null;
  try {
    o = obj(JSON.parse(line));
  } catch {
    /* below */
  }
  if (!o) throw new RunCallError("failed", "the driver said something else");
  if (o.ok !== true) throw new RunCallError("failed", String(o.error ?? "the driver refused").slice(0, 1500));
  const r = obj(o.result) ?? {};
  const content = (Array.isArray(r.content) ? r.content : []).map(obj);
  const text = content.filter((c) => c?.type === "text").map((c) => String(c?.text ?? "")).join("\n");
  const data = obj(r.structuredContent) ?? {};
  if (r.isError === true) throw new RunCallError(refusedAs(data), howToo(text, data));
  const image = content.find((c) => c?.type === "image" && typeof c.data === "string");
  return { text, data, picture: image ? String(image.data) : null };
}

const refusedAs = (data: Record<string, unknown>): "missing" | "failed" => {
  const code = String(obj(data.refusal)?.code ?? data.code ?? "");
  return code === "stale_element_token" || code === "window_id_not_found" ? "missing" : "failed";
};

/** A refusal in this program's words: the driver names its own arguments. */
function howToo(text: string, data: Record<string, unknown>): string {
  const code = String(obj(data.refusal)?.code ?? data.code ?? "");
  if (code === "stale_element_token") return "that ref is from an older look: app.look() again, then use a ref of that one";
  if (code === "screenshot_context_missing") return "take a picture of the window first (app.shot() or app.look()): {x, y} are pixels of the last one";
  // A window on another desktop, a part of it past the screen's edge: the driver can't place a point there.
  if (code === "px_frame_mismatch") return "the window isn't all on the screen now, so a point of it can't be used: act by a ref from app.look() (app.click(ref), app.fill(ref, text)), or have your owner bring it into view with computer.ask(why)";
  if (code === "background_unavailable" && /electron/i.test(text)) return "this app takes no typing, keys or scrolling while it is behind: write a field with app.fill(ref, text), all of what it should hold; press things by their ref, app.click(ref); or try this with {front: true}: the window comes to the front for it, and what your owner had in front comes back";
  const front = obj(data.escalation)?.recommended === "foreground" ? " Try it with {front: true}: the window comes to the front for it, and what your owner had in front comes back." : "";
  return `${text.slice(0, 1200)}${front}`;
}

/** A thing in a window, as a look lists it. */
export interface Item {
  ref: string;
  role: string;
  name: string;
  value?: string;
  /** Can't be used now. */
  off?: true;
}

export interface Look {
  title: string;
  /** The picture's size: what {x, y} are in. */
  w: number;
  h: number;
  text: string;
  items: Item[];
  /** Why it lists little, where the app says little of itself. */
  note?: string;
}

/** What a ref stands for in the driver. `secret`: a password field. */
export interface Ref {
  token: string;
  secret: boolean;
  name: string;
  role: string;
  /** Where on the screen, where the driver says. */
  frame?: { x: number; y: number; w: number; h: number };
}

const role = (r: unknown): string =>
  String(r ?? "")
    .replace(/^AX/, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();

const readFrame = (v: unknown): Pick<Ref, "frame"> => {
  const f = obj(v);
  const [x, y, w, h] = [f?.x, f?.y, f?.w, f?.h].map(Number);
  return w > 0 && h > 0 && Number.isFinite(x) && Number.isFinite(y) ? { frame: { x, y, w, h } } : {};
};

const isSecret = (e: Record<string, unknown>): boolean => /secure|password/i.test(`${String(e.role ?? "")} ${String(e.subrole ?? "")}`);

/** The driver's reading of a window, as the program sees it, and what its refs
 *  stand for. A password field's value is never in it. */
export function readLook(data: Record<string, unknown>, title: string): { look: Look; refs: Map<string, Ref> } {
  const refs = new Map<string, Ref>();
  const items: Item[] = [];
  let hidden = 0;
  for (const x of Array.isArray(data.elements) ? data.elements : []) {
    const e = obj(x);
    if (!e || typeof e.element_index !== "number" || typeof e.element_token !== "string") continue;
    const ref = `e${e.element_index}`;
    const secret = isSecret(e);
    // The driver labels a filled field with what is in it: its own title, if it has one, is the name.
    const filled = e.label === e.value && typeof e.title === "string" && e.title !== "";
    const name = String((secret ? (e.title ?? e.description ?? e.placeholder) : filled ? e.title : e.label) ?? "").slice(0, 200);
    refs.set(ref, { token: e.element_token, secret, name, role: role(e.role), ...readFrame(e.frame) });
    if (items.length >= MAX_ITEMS) {
      hidden += 1;
      continue;
    }
    const value = !secret && typeof e.value === "string" && e.value !== name ? e.value.slice(0, 2000) : "";
    items.push({ ref, role: secret ? "password field" : role(e.role), name, ...(value ? { value } : null), ...(e.enabled === false ? { off: true as const } : null) });
  }
  const tree = typeof data.tree_markdown === "string" ? data.tree_markdown : "";
  const text = dropSecrets(tree, refs);
  const few = items.length < 15;
  const why = data.degraded === true && typeof data.degraded_reason === "string" ? data.degraded_reason.slice(0, 400) : "";
  const note = hidden ? `${hidden} more: look({find: "words"}) for one of them` : few ? `this window names little of what is in it${why ? ` (${why})` : ""}: take app.shot() and use {x, y} of the picture` : "";
  return {
    look: {
      title,
      w: Number(data.screenshot_width) || 0,
      h: Number(data.screenshot_height) || 0,
      text: text.replace(/^(\s*- )\[(\d+)\]/gm, "$1[e$2]").slice(0, MAX_READ),
      items,
      ...(note ? { note } : null),
    },
    refs,
  };
}

/** What a password field holds (dots, or not) stays out of the text too. The
 *  driver's own row for one says only its role, which is a plain text field's:
 *  the row is written anew, from its ref. */
const dropSecrets = (tree: string, refs: ReadonlyMap<string, Ref>): string =>
  tree
    .split("\n")
    .map((l) => {
      const row = /^(\s*- )\[(\d+)\]/.exec(l);
      const ref = row && refs.get(`e${row[2]}`);
      if (ref?.secret) return `${row![1]}[${row![2]}] password field${ref.name ? ` "${ref.name}"` : ""}`;
      return /AXSecure/i.test(l) ? l.replace(/ = ".*"/, "") : l;
    })
    .join("\n");

/** The one thing a program's words mean, of what the last look listed. */
export function byWords(refs: ReadonlyMap<string, Ref>, said: string): Ref {
  const w = plain(said);
  const all = [...refs.values()];
  const same = all.filter((r) => plain(r.name) === w);
  const near = same.length ? same : all.filter((r) => r.name && plain(r.name).includes(w));
  if (near.length === 1) return near[0];
  if (!near.length) throw new RunCallError("missing", `nothing in the window is called "${said}"`);
  const which = [...refs].filter(([, r]) => near.includes(r)).slice(0, 8).map(([ref, r]) => `${ref} "${r.name.slice(0, 40)}"`);
  throw new RunCallError("missing", `${near.length} things are called "${said}": say which by its ref (${which.join(", ")})`);
}

/** What an action came to, as the program hears it: the driver's
 *  `confirmed`, or `unsure` — look again before the next step. */
export function readDone(a: Answer): { done: "confirmed" | "unsure"; note?: string } {
  const e = a.data.effect;
  if (e === "confirmed") return { done: "confirmed" };
  const note = e === "suspected_noop" ? "it looks like nothing happened: look again, or try {front: true}" : "";
  return { done: "unsure", ...(note ? { note } : null) };
}

// ── the words the program runs in ───────────────────────────────────────────

export const COMPUTER_NAMES = ["apps", "screen", "open", "ask"] as const;
export const APP_NAMES = ["name", "id", "windows", "look", "shot", "click", "type", "fill", "key", "scroll"] as const;

/** What a program threw, with what there is when it called something there isn't. */
export function computerNamesToo(message: string): string {
  const missed = /^TypeError: [\w$.]+\.([\w$]+) is not a function/.exec(message)?.[1];
  if (!missed || missed in Array.prototype || missed in String.prototype) return message;
  return `${message}\n(an app has ${APP_NAMES.join(", ")}; computer has ${COMPUTER_NAMES.join(", ")})`;
}

/** What a program has, in its own page: `computer`, an app for each it
 *  opened, `console` and `sleep`. */
export const COMPUTER_PRELUDE = `(() => {
${PRELUDE_BASE}
  const made = new Map();
  const app = ({ id, name }) => {
    if (made.has(id)) return made.get(id);
    const on = (op, args, opts) => call(op, Object.assign({ app: id }, opts || null, args));
    const a = Object.freeze({
      id,
      name,
      windows: () => on("windows"),
      look: (opts) => on("look", null, opts),
      shot: (name, opts) => on("shot", name === undefined ? {} : { name: String(name) }, opts),
      click: (target, opts) => on("click", { target }, opts),
      type: (value, opts) => on("type", { text: String(value) }, opts),
      fill: (target, value, opts) => on("fill", { target, text: String(value) }, opts),
      key: (key, opts) => on("key", { key: String(key) }, opts),
      scroll: (by = 5, opts) => on("scroll", { by: Number(by) }, opts),
    });
    made.set(id, a);
    return a;
  };
  const computer = Object.freeze({
    apps: () => call("apps"),
    screen: (on) => call("screen", { on }),
    open: async (name) => app(await call("open", { name: String(name) })),
    ask: (why) => call("ask", { why: String(why) }),
  });
  return { computer, console, sleep };
})()`;

export const wrapComputerProgram = (program: string): string => wrapWith("computer, console, sleep", COMPUTER_PRELUDE, program);
