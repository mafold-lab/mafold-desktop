// What a program does in one of its tabs (cap `browser-runs`): pageScripts.ts's
// look and real input, and the DevTools protocol's fixed list (plan.ts
// `CDP_ALLOWED`), through the tab's unsealed methods — the page's own tag
// can do none of it (sites.ts). The rules are pageScripts.ts's too: never a
// password field, never a mafold.com page signed in as the person, and an
// address only where a tab may go. One difference: the tab is in the
// background, so nothing here takes the keyboard from the person's own tab
// (tabs.ts emulates the focus, keyboard.ts gives it back after a press), and
// asking whether the keyboard is in a
// password field doesn't hang on the tab having it. And a press goes to the
// frame under it, a wheel over a frame from another site scrolls it by script
// (frames.ts): the page holds a tab out of sight in a way an iframe from
// another site gets neither a press nor a wheel through.

import type { WebContents } from "electron";

import { decideSiteNavigation } from "../policy";
import type { Shell } from "../shell";
import { BOX_JS, KEY_CODES, LENT_TEXT, LOOK_SCRIPT, NAME_JS, PRESSABLES_JS } from "../pageScripts";
import { showsLentMafold } from "../siteSignIn";
import { unsealed } from "../sites";
import type { SiteAgentKey, SiteAgentLook } from "../../shared/desktopHost.generated";
import { farFrames, frameOffset, FrameWorlds, framePath, scrollIn, type FarFrame, type FramePoint, type Send } from "./frames";
import type { Keyboard } from "./keyboard";
import { MENU_JS, PICKER_TYPES } from "./pickers";
import { CDP_ALLOWED, CDP_TYPING, keysSent, type KeySent, LOAD_MS, MAX_ANSWER, MAX_READ, RunCallError } from "./plan";
import type { FileAsk } from "./tabs";

/** The scripts' world in the tab's top frame (siteFreeze.ts uses 1998). */
const WORLD = 1997;
/** A shot as the agent gets it: wide enough to read, small enough to carry. */
const SHOT_WIDTH = 1280;
const SHOT_QUALITY = 70;
/** How often `wait` looks for its words. */
const POLL_MS = 250;
/** How long a picture may take: one of a tab off the page never comes. */
const SHOT_MS = 5_000;
/** How long after a press a page may take to ask for a file: Chromium lets it
 *  for five seconds. */
const FILE_ASK_MS = 6_000;
const NOT_DRAWN = "the tab isn't drawn (the page hides it), so there is nothing to take a picture of";

/** The options a program hears a list has, at most. */
const MAX_OPTIONS = 40;

/** The thing `target` names, or null, as source: by a ref from the last look
 *  or the words on it — among what the last look saw, then in the page as it
 *  is, so a program needn't look first. `lists`: a list called that comes
 *  before anything else that is. */
const thingJs = (target: string, lists = false): string => `(() => {
  const want = ${JSON.stringify(target)}, refs = window.__mfRefs || new Map(), at = refs.get(want);
  if (at && at.isConnected) return at;
  const said = ${NAME_JS};
  const pick = (all) => all.find((e) => said(e) === want) || all.find((e) => said(e).startsWith(want + " ")) || all.find((e) => said(e).includes(want));
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width >= 1 && r.height >= 1; };
  const seen = [...refs.values()].filter((e) => e.isConnected), now = ${PRESSABLES_JS}().filter(shown), list = (e) => e.tagName === "SELECT";
  return (${lists} && (pick(seen.filter(list)) || pick(now.filter(list)))) || pick(seen) || pick(now) || null;
})()`;

/** The thing a `click` or a `fill` means: scrolled into view, where it is now,
 *  whether it is a password field, and whether it is `set` rather than pressed
 *  or typed into — a list, or a field with a picker (pickers.ts). `select`:
 *  what is in a field is selected, for `fill` to write over. */
export const findScript = (target: string, select: boolean): string => `(() => {
  const el = ${thingJs(target)};
  if (!el) return null;
  const pw = el.tagName === "INPUT" && el.type === "password";
  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  if (${select} && !pw) {
    el.focus();
    if (typeof el.select === "function") el.select();
    else if (el.isContentEditable) { const d = el.ownerDocument, r = d.createRange(); r.selectNodeContents(el); const s = d.defaultView.getSelection(); s.removeAllRanges(); s.addRange(r); }
  }
  const r = (${BOX_JS})(el);
  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h), pw, ...(${MENU_JS}(el) ? { set: "list" } : el.tagName === "SELECT" || (el.tagName === "INPUT" && ${JSON.stringify(PICKER_TYPES)}.includes(el.type)) ? { set: "field" } : {}) };
})()`;

/** Set a list to one of its options — by the option's words, else its value,
 *  else words that hold it — or a field with a picker to a value, and say
 *  `input` and `change` to the page, as Playwright's `selectOption` does:
 *  what is then set, or why it wasn't. `lists`: only a list will do. */
export const setScript = (target: string, to: string, lists: boolean): string => `(() => {
  const el = ${thingJs(target, lists)}, to = ${JSON.stringify(to)};
  if (!el) return null;
  const tag = el.tagName, clean = (s) => s.replace(/\\s+/g, " ").trim();
  if (tag !== "SELECT" && (${lists} || tag !== "INPUT")) return { not: tag.toLowerCase() };
  if (el.matches(":disabled")) return { disabled: clean(${NAME_JS}(el)) };
  const said = () => { for (const t of ["input", "change"]) el.dispatchEvent(new Event(t, { bubbles: true, composed: true })); };
  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  if (tag === "INPUT") {
    if (el.readOnly) return { disabled: clean(${NAME_JS}(el)) };
    const had = el.value;
    el.value = to;
    if (to && (el.type === "color" ? el.value !== to.toLowerCase() : !el.value)) { el.value = had; return { type: el.type }; }
    if (el.value !== had) said();
    return { value: el.value, label: el.value };
  }
  const all = [...el.options], words = (o) => clean(o.label), low = to.toLowerCase();
  const o = all.find((o) => words(o) === to) || all.find((o) => o.value === to) || (low && all.find((o) => words(o).toLowerCase().includes(low)));
  if (!o) return { options: all.slice(0, ${MAX_OPTIONS}).map(words), more: Math.max(0, all.length - ${MAX_OPTIONS}) };
  if (o.matches(":disabled")) return { disabled: words(o) };
  if (!o.selected) { o.selected = true; said(); }
  return { value: o.value, label: words(o) };
})()`;

type Set = { value: string; label: string } | { not: string } | { disabled: string } | { type: string } | { options: string[]; more: number };

/** How a field with a picker takes its value. */
const WRITTEN: Record<(typeof PICKER_TYPES)[number], string> = {
  date: "2026-12-31",
  month: "2026-12",
  week: "2026-W53",
  time: "18:30",
  "datetime-local": "2026-12-31T18:30",
  color: "#ff8800",
};

/** Things a look may list, the tab's frames together. */
const MAX_ITEMS = 300;
/** How long one frame read by the protocol may take to place or to answer:
 *  a frame still loading may never (the scroll probe's Wikipedia, 12-20). */
const FRAME_MS = 3_000;
/** A ref a look gave a thing in a frame it read by the protocol: `f2.e5`. */
const FAR_REF = /^f(\d+)\.(e\d+)$/;

/** `set`: a list a press doesn't open, or another thing a `fill` sets. */
type Box = { x: number; y: number; w: number; h: number; pw: boolean; set?: "list" | "field" };
/** Where a thing's middle is in the top frame, and in a frame's own session
 *  when it is in one. */
type Found = { x: number; y: number; pw: boolean; set?: Box["set"]; in?: FramePoint };

/** A look in a frame read by the protocol — unless the frame around it reads
 *  it already (`about:srcdoc` names another origin to the protocol, 12-20). */
const FAR_LOOK_SCRIPT = `(() => {
  let reached = null;
  try { reached = window.frameElement; } catch {}
  return reached ? null : ${LOOK_SCRIPT};
})()`;

/** How long typing waits for the last press or key to be done with: a page
 *  that never is (its own dialog is open) isn't typed into. */
const LANDED_MS = 5_000;
/** The same where nothing says when it was (DevTools open on the tab, a key in
 *  a frame from another site). */
const LANDED_GUESS_MS = 300;

/** The pointer's events of `Input.dispatchMouseEvent` that go to the frame
 *  under them; a wheel over one scrolls it by script (frames.ts). */
const PRESS_TYPES: ReadonlySet<unknown> = new Set(["mousePressed", "mouseReleased", "mouseMoved"]);

/** The commands Chromium gives the keyboard to a tab for (keyboard.ts). */
const TAKES_KEYBOARD: ReadonlySet<string> = new Set(["Input.dispatchMouseEvent mousePressed", "Input.dispatchTouchEvent touchStart", "Input.dispatchTouchEvent touchEnd"]);

/** Whether this frame's keyboard is in a password field, shadow roots
 *  included. Not whether the frame has the focus: a background tab never has. */
export const PASSWORD_SCRIPT = `(() => {
  let a = document.activeElement;
  while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
  return !!(a && a.tagName === "INPUT" && a.type === "password");
})()`;

/** The page's words, as many as a read carries. */
const READ_SCRIPT = `(() => ({ url: location.href, title: document.title, text: (document.body ? document.body.innerText : "").replace(/[ \\t]+/g, " ").replace(/\\n\\s*\\n+/g, "\\n").slice(0, ${MAX_READ}) }))()`;

/** The same words of a frame read by the protocol, unless the frame around it
 *  reads it already. */
const FAR_READ_SCRIPT = `(() => {
  let reached = null;
  try { reached = window.frameElement; } catch {}
  return reached ? "" : ${READ_SCRIPT}.text;
})()`;

/** What a frame shows, as a mark that changes with it — "" while it shows
 *  nothing, or is on its way in: an animation that has an end hasn't reached
 *  it (a spinner has none). */
const SHOWN_SCRIPT = `(() => {
  const b = document.body;
  if (!b || !(b.innerText.trim() || b.querySelector("canvas,img,video,input,button"))) return "";
  if (document.getAnimations().some((a) => a.playState === "running" && a.effect && isFinite(a.effect.getComputedTiming().endTime))) return "";
  return b.innerText.length + "/" + b.getElementsByTagName("*").length;
})()`;
const STALE_SHOTS = 3;
const ENTER_MS = 3_000;
const ENTER_POLL_MS = 150;

/** What a look carries of a page's words (pageScripts.ts `LOOK_SCRIPT`). */
const LOOK_WORDS = 4_000;
const joined = (top: string, frames: string[], max: number): string => [top, ...frames].filter((t) => t.trim()).join("\n").slice(0, max);

const hasText = (text: string): string => `(() => !!document.body && document.body.innerText.includes(${JSON.stringify(text)}))()`;

/** `p`, or null once `ms` went by or it failed. */
const within = <T>(ms: number, p: Promise<T>): Promise<T | null> => Promise.race([p.catch(() => null), sleep(ms).then(() => null)]);

const inWorld = async <T>(c: WebContents, code: string): Promise<T> => (await unsealed(c).executeJavaScriptInIsolatedWorld(WORLD, [{ code }])) as T;

/** `inWorld` for a poll, which has an end of its own: Electron holds a script
 *  until the page has loaded, and one that never does would hold the poll. */
const askWorld = <T>(c: WebContents, code: string): Promise<T | null> => within(ASK_MS, inWorld<T>(c, code));
const ASK_MS = 1_000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The keyboard in a password field of any frame — asked in the scripts'
 *  own world in the top frame, where the site can't answer for it. A frame
 *  that can't say counts as one: nothing is typed on a guess. */
async function keyboardInPassword(c: WebContents): Promise<boolean> {
  for (const frame of c.mainFrame.framesInSubtree) {
    try {
      if (frame === c.mainFrame ? await inWorld<boolean>(c, PASSWORD_SCRIPT) : await frame.executeJavaScript(PASSWORD_SCRIPT)) return true;
    } catch {
      if (frame === c.mainFrame) return true;
    }
  }
  return false;
}

export class PageApi {
  /** Tabs whose last press went into a frame from another site: its session. */
  private readonly pressedFar = new WeakMap<WebContents, string>();
  /** Where each tab's pointer was left in its top frame. */
  private readonly pointer = new WeakMap<WebContents, { x: number; y: number }>();
  /** Each tab's frames read by the protocol, as its last look numbered them. */
  private readonly looked = new WeakMap<WebContents, FarFrame[]>();
  private readonly worlds = new WeakMap<WebContents, FrameWorlds>();
  /** Each tab's last press or key: settles once the page is done with it. */
  private readonly landing = new WeakMap<WebContents, Promise<unknown>>();
  /** Each tab's last call that acts: they go one after another, awaited by
   *  the program or not. */
  private readonly acting = new WeakMap<WebContents, Promise<unknown>>();

  constructor(
    private readonly shell: Shell,
    /** The sessions of a held tab's frames from other sites (tabs.ts). */
    private readonly frames: (c: WebContents) => ReadonlyMap<string, string>,
    /** The page of a held tab asking for a file, or null after `ms` (tabs.ts). */
    private readonly fileAsk: (c: WebContents, ms: number) => Promise<FileAsk | null>,
    /** A press leaves the person's keyboard where it is. */
    private readonly keyboard: Pick<Keyboard, "keep">,
    /** The person has paused in their typing, and the run still has the tab:
     *  asked before what a press is for is looked for, as it may move. */
    private readonly clear: (c: WebContents) => Promise<void>,
    /** Something the program should know, in its log. */
    private readonly say: (c: WebContents, text: string) => void,
  ) {}

  /** The frames from other sites under a point of the tab, the top frame
   *  first, with the point in each — the top frame alone when the tab has no
   *  frames to follow (DevTools open on it). */
  private async framePath(c: WebContents, x: number, y: number): Promise<FramePoint[]> {
    const frames = this.frames(c);
    if (frames.size === 0 || !c.debugger.isAttached()) return [{ x, y }];
    return framePath(this.send(c), frames, x, y);
  }

  private async frameAt(c: WebContents, x: number, y: number): Promise<FramePoint> {
    const path = await this.framePath(c, x, y);
    return path[path.length - 1];
  }

  private send(c: WebContents): Send {
    return (method, params, session) => c.debugger.sendCommand(method, params, session) as Promise<unknown>;
  }

  private inTurn<T>(c: WebContents, act: () => Promise<T>): Promise<T> {
    const turn = (this.acting.get(c) ?? Promise.resolve()).then(act, act);
    this.acting.set(c, turn.catch(() => undefined));
    return turn;
  }

  private lands(c: WebContents, done: Promise<unknown>): void {
    this.landing.set(c, done.catch(() => undefined));
  }

  /** Refuse to type into a password field — asked once the page is done with
   *  the last press or key, which may be what puts the keyboard in one: a
   *  script gets to a page ahead of a press sent before it when the computer
   *  is busy (54 of 60 on two crowded cores, 12-22). */
  private async notInPassword(c: WebContents): Promise<void> {
    const landed = await Promise.race([(this.landing.get(c) ?? Promise.resolve()).then(() => true), sleep(LANDED_MS).then(() => false)]);
    if (!landed) throw new RunCallError("failed", "the page hasn't taken the last press yet, so nothing is typed");
    if (await keyboardInPassword(c)) throw new RunCallError("password", "the keyboard is in a password field");
  }

  /** A wheel at a point: over a frame from another site, that frame scrolls
   *  by script (frames.ts `scrollIn`); otherwise, or when no frame there can
   *  move, false — the top frame's real wheel is the caller's. */
  private async scrolledInFrames(c: WebContents, x: number, y: number, dx: number, dy: number): Promise<boolean> {
    const path = await this.framePath(c, x, y);
    return path.length > 1 && scrollIn(this.send(c), path, dx, dy);
  }

  /** Nothing is read or done on a mafold.com page signed in as the person. */
  private lent(c: WebContents): void {
    if (showsLentMafold(this.shell, c)) throw new RunCallError("mafold", LENT_TEXT);
  }

  async goto(c: WebContents, url: string): Promise<{ url: string; title: string }> {
    if (decideSiteNavigation(url) !== "allow") throw new RunCallError("refused", `a tab doesn't go to ${url}`);
    await Promise.race([c.loadURL(url).catch(() => undefined), sleep(LOAD_MS)]);
    return { url: c.getURL(), title: c.getTitle() };
  }

  /** What a page of ours that draws a `mafold://` place says of it (its root's
   *  `data-place`, mafold-web components/PlaceAlone.tsx): "ready", or why not. "" when it has said
   *  nothing for `ms`. */
  async placeSaid(c: WebContents, ms: number): Promise<string> {
    const until = Date.now() + ms;
    for (;;) {
      if (c.isDestroyed()) throw new RunCallError("closed", "that tab is gone");
      const said = (await askWorld<string>(c, `document.documentElement.dataset.place || ""`)) ?? "";
      if (said || Date.now() >= until) return said;
      await sleep(POLL_MS);
    }
  }

  /** Until a place's frames show the same thing twice running, or
   *  `ENTER_MS`: an app has a quiet moment between its shell and its data. An app of ours is up for the page once its document has
   *  loaded; its data and its fade come after, and a picture taken as it
   *  opened was of an empty page (12-28). */
  async placeDrawn(c: WebContents): Promise<void> {
    const until = Date.now() + ENTER_MS;
    let last = "";
    while (!c.isDestroyed() && Date.now() < until) {
      const frames = await this.farFrames(c);
      if (!frames.length) return;
      const shown = await Promise.all(frames.map((f) => within(ASK_MS, this.inFrame<string>(c, f, SHOWN_SCRIPT))));
      const now = shown.every(Boolean) ? shown.join(" ") : "";
      if (now && now === last) return;
      last = now;
      await sleep(ENTER_POLL_MS);
    }
  }

  /** The frames of a held tab its top frame's script can't read (frames.ts),
   *  none when the debugger isn't ours. */
  private async farFrames(c: WebContents): Promise<FarFrame[]> {
    if (!c.debugger.isAttached()) return [];
    return (await within(FRAME_MS, farFrames(this.send(c), this.frames(c)))) ?? [];
  }

  private inFrame<T>(c: WebContents, f: FarFrame, code: string): Promise<T> {
    let w = this.worlds.get(c);
    if (!w) this.worlds.set(c, (w = new FrameWorlds()));
    return w.evaluate<T>(this.send(c), f, code);
  }

  /** What the tab shows that can be acted on: the top frame's, then each
   *  frame's it can't read itself (Stripe's card field, 12-20), placed where
   *  the frame is and named `f<frame>.<ref>`. A frame not shown, or that
   *  doesn't answer, is left out. */
  async look(c: WebContents): Promise<SiteAgentLook> {
    if (showsLentMafold(this.shell, c)) return { url: c.getURL(), title: c.getTitle(), w: 0, h: 0, items: [], text: LENT_TEXT };
    const seen = await inWorld<SiteAgentLook | null>(c, LOOK_SCRIPT);
    if (!seen || typeof seen !== "object") throw new RunCallError("failed", "the page didn't answer");
    const kept: FarFrame[] = [];
    this.looked.set(c, kept);
    for (const f of await this.farFrames(c)) {
      if (seen.items.length >= MAX_ITEMS) break;
      const at = await within(FRAME_MS, frameOffset(this.send(c), this.frames(c), f));
      if (!at) continue;
      const inner = await within(FRAME_MS, this.inFrame<SiteAgentLook | null>(c, f, FAR_LOOK_SCRIPT));
      if (!inner) continue;
      kept.push(f);
      for (const item of inner.items) {
        const x = Math.round(item.x + at.x);
        const y = Math.round(item.y + at.y);
        const placed = { ...item, ref: `f${kept.length}.${item.ref}`, x, y };
        if (y + item.h < 0 || y > seen.h) placed.off = true;
        else delete placed.off;
        seen.items.push(placed);
        if (seen.items.length >= MAX_ITEMS) break;
      }
    }
    seen.text = joined(seen.text, await this.placeWords(c), LOOK_WORDS);
    return seen;
  }

  /** The words in the frames of a `mafold://` page. An app of ours, or an HTML
   *  file, is a frame there: without them the agent had an app's buttons and
   *  not a word of it (12-28). Any other site's frames are mostly ads', and
   *  stay out of its text. */
  private async placeWords(c: WebContents): Promise<string[]> {
    if (!this.shell.browserRuns?.placed(c)) return [];
    const said = await Promise.all((await this.farFrames(c)).map((f) => within(FRAME_MS, this.inFrame<string>(c, f, FAR_READ_SCRIPT))));
    return said.filter((t): t is string => typeof t === "string" && !!t.trim());
  }

  async read(c: WebContents): Promise<{ url: string; title: string; text: string }> {
    this.lent(c);
    const said = await inWorld<{ url: string; title: string; text: string }>(c, READ_SCRIPT);
    return { ...said, text: joined(said.text, await this.placeWords(c), MAX_READ) };
  }

  /** Where the thing's middle is now, in the tab's top frame, and whether it
   *  is a password field: a ref from the last look, or the words on it — in
   *  the top frame's reach first, then in each frame read by the protocol. */
  private async find(c: WebContents, target: string, select: boolean): Promise<Found> {
    const far = FAR_REF.exec(target);
    if (far) {
      const f = this.looked.get(c)?.[Number(far[1]) - 1];
      const found = f ? await this.findIn(c, f, far[2], select) : null;
      if (found) return found;
    } else {
      const box = await inWorld<Box | null>(c, findScript(target, select));
      if (box) return { x: Math.round(box.x + box.w / 2), y: Math.round(box.y + box.h / 2), pw: box.pw, set: box.set };
      if (!/^e\d+$/.test(target)) {
        for (const f of await this.farFrames(c)) {
          const found = await this.findIn(c, f, target, select);
          if (found) return found;
        }
      }
    }
    throw new RunCallError("missing", `nothing in the page is called "${target}"`);
  }

  /** `findScript` in a frame read by the protocol: its middle in the top
   *  frame, and — for a frame with a session of its own, or inside one — in
   *  that session's frame, where the press goes straight in: the thing may be
   *  out of the top frame's view (Stripe's email, below the fold, 12-20), and
   *  scrolling it into view doesn't reach past a frame from another site in
   *  a tab held out of sight. */
  private async findIn(c: WebContents, f: FarFrame, target: string, select: boolean): Promise<Found | null> {
    const box = await within(FRAME_MS, this.inFrame<Box | null>(c, f, findScript(target, select)));
    if (!box) return null;
    const send = this.send(c);
    const at = await within(FRAME_MS, frameOffset(send, this.frames(c), f));
    if (!at) return null;
    const mx = box.x + box.w / 2;
    const my = box.y + box.h / 2;
    const found: Found = { x: Math.round(mx + at.x), y: Math.round(my + at.y), pw: box.pw, set: box.set };
    if (f.session === undefined) return found;
    if (f.root) return { ...found, in: { session: f.session, x: Math.round(mx), y: Math.round(my) } };
    const own = [...this.frames(c)].find(([, s]) => s === f.session)?.[0];
    const base = own ? await within(FRAME_MS, frameOffset(send, this.frames(c), { session: f.session, frameId: own, root: true })) : null;
    return base ? { ...found, in: { session: f.session, x: Math.round(mx + at.x - base.x), y: Math.round(my + at.y - base.y) } } : found;
  }

  /** A press at a point of the top frame — or straight into a frame's
   *  session at its own point (`find`'s `in`). */
  private async press(c: WebContents, x: number, y: number, into?: FramePoint): Promise<void> {
    const at = into ?? (await this.frameAt(c, x, y));
    this.pressed(c, at);
    let done: Promise<unknown> = Promise.resolve();
    await this.keyboard.keep(c, () => {
      done = this.sendPress(c, x, y, at);
      this.lands(c, done);
      return done;
    });
    if (at.session) await done;
  }

  /** The press itself: settles once the page is done with it. */
  private sendPress(c: WebContents, x: number, y: number, at: FramePoint): Promise<unknown> {
    if (c.debugger.isAttached()) {
      const send = (type: string, more: object) => c.debugger.sendCommand("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, ...more }, at.session);
      return Promise.all([
        send("mouseMoved", { button: "none" }),
        send("mousePressed", { button: "left", buttons: 1, clickCount: 1 }),
        send("mouseReleased", { button: "left", clickCount: 1 }),
      ]);
    }
    const real = unsealed(c);
    real.sendInputEvent({ type: "mouseMove", x, y });
    real.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
    real.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
    return sleep(LANDED_GUESS_MS);
  }

  private pressed(c: WebContents, at: FramePoint): void {
    if (at.session) this.pressedFar.set(c, at.session);
    else {
      this.pressedFar.delete(c);
      this.pointer.set(c, { x: at.x, y: at.y });
    }
  }

  /** A real press, where the thing is. On a list it only takes the keyboard
   *  there (pickers.ts), and the program hears how to pick. */
  click(c: WebContents, target: string): Promise<void> {
    return this.inTurn(c, async () => {
      await this.clear(c);
      this.lent(c);
      const at = await this.find(c, target, false);
      await this.press(c, at.x, at.y, at.in);
      if (at.set === "list") this.say(c, `${JSON.stringify(target)} is a list, and a press doesn't open it: tab.select(${JSON.stringify(target)}, option) picks one, tab.look() says what it has`);
    });
  }

  /** Pick an option of a list: a press can't, as the open list isn't the
   *  page's (pickers.ts). */
  select(c: WebContents, target: string, option: string): Promise<{ value: string; label: string }> {
    return this.inTurn(c, async () => {
      await this.clear(c);
      this.lent(c);
      return this.set(c, target, option, true);
    });
  }

  /** `setScript` where the thing is, as `find` looks for it. */
  private async set(c: WebContents, target: string, to: string, lists: boolean): Promise<{ value: string; label: string }> {
    const far = FAR_REF.exec(target);
    let said: Set | null = null;
    if (far) {
      const f = this.looked.get(c)?.[Number(far[1]) - 1];
      if (f) said = await within(FRAME_MS, this.inFrame<Set | null>(c, f, setScript(far[2], to, lists)));
    } else {
      said = await inWorld<Set | null>(c, setScript(target, to, lists));
      if ((!said || "not" in said) && !/^e\d+$/.test(target)) {
        for (const f of await this.farFrames(c)) {
          const there = await within(FRAME_MS, this.inFrame<Set | null>(c, f, setScript(target, to, lists)));
          if (there && !("not" in there)) {
            said = there;
            break;
          }
        }
      }
    }
    if (!said) throw new RunCallError("missing", `nothing in the page is called "${target}"`);
    if ("not" in said) throw new RunCallError("failed", `"${target}" is a <${said.not}>, not a <select>: click it, then click the option`);
    if ("disabled" in said) throw new RunCallError("failed", `"${said.disabled}" can't be set now: the page has it disabled`);
    if ("type" in said) throw new RunCallError("failed", `"${target}" is a ${said.type} field, and "${to}" isn't one: write it as ${WRITTEN[said.type as keyof typeof WRITTEN]}`);
    if ("options" in said) throw new RunCallError("missing", `"${target}" has no option "${to}"; it has: ${said.options.join(" | ")}${said.more ? ` | and ${said.more} more` : ""}`);
    return said;
  }

  /** Press a field, and write `text` over what is in it; a list, or a field
   *  with a picker, is set to it. Never a password field: refused before it is
   *  pressed. */
  fill(c: WebContents, target: string, text: string): Promise<void> {
    return this.inTurn(c, async () => {
      await this.clear(c);
      this.lent(c);
      const at = await this.find(c, target, false);
      if (at.pw) throw new RunCallError("password", "that's a password field");
      if (at.set) return void (await this.set(c, target, text, false));
      await this.press(c, at.x, at.y, at.in);
      await this.notInPassword(c);
      await this.find(c, target, true);
      await this.notInPassword(c);
      if (text) await this.insert(c, text);
      else this.strike(c, "Backspace");
    });
  }

  /** Press the thing that asks for a file — the site's button, or the field
   *  itself — and answer with `files`, as a person picking them in the dialog
   *  would. The input that asked gets them, wherever it is: sites hide it, or
   *  make it on the press (the Chrome Web Store's, 12-22). */
  upload(c: WebContents, target: string, files: string[]): Promise<void> {
    return this.inTurn(c, async () => {
      await this.clear(c);
      this.lent(c);
      if (!c.debugger.isAttached()) throw new RunCallError("failed", "the tab has no protocol now (DevTools is open on it?)");
      const at = await this.find(c, target, false);
      const asking = this.fileAsk(c, FILE_ASK_MS);
      await this.press(c, at.x, at.y, at.in);
      const asked = await asking;
      if (!asked) throw new RunCallError("failed", `pressing "${target}" didn't make the page ask for a file`);
      if (asked.input === undefined) throw new RunCallError("failed", "the page asks for files in a way that can't be answered here (showOpenFilePicker)");
      if (files.length > 1 && !asked.many) throw new RunCallError("failed", `the page takes one file here, not ${files.length}`);
      this.lent(c);
      await c.debugger.sendCommand("DOM.setFileInputFiles", { files, backendNodeId: asked.input }, asked.session);
    });
  }

  type(c: WebContents, text: string): Promise<void> {
    return this.inTurn(c, async () => {
      this.lent(c);
      await this.notInPassword(c);
      await this.insert(c, text);
    });
  }

  /** Text where the keyboard is. Electron's own `insertText` never settles
   *  once a press put the keyboard in a frame from another site (the e2e,
   *  12-20), so there it goes through the protocol — which, in the top frame,
   *  types nothing on some sites (httpbin's form on cicd, 12-20). */
  private async insert(c: WebContents, text: string): Promise<void> {
    const far = this.pressedFar.get(c);
    if (far && c.debugger.isAttached()) await c.debugger.sendCommand("Input.insertText", { text }, far);
    else await unsealed(c).insertText(text);
  }

  key(c: WebContents, key: SiteAgentKey): Promise<void> {
    return this.inTurn(c, async () => {
      this.lent(c);
      await this.notInPassword(c);
      this.strike(c, key);
    });
  }

  /** A key down and up, to this tab: the protocol's keys go to whatever has the
   *  window's keyboard, the box the person is typing in (12-26). What says the
   *  key is done with is the answer to a pointer that doesn't move, behind it
   *  in the page's one line of input. */
  private strike(c: WebContents, key: SiteAgentKey): void {
    const keyCode = KEY_CODES[key];
    this.sendKeys(c, [
      { type: "keyDown", keyCode, modifiers: [] },
      ...(key === "Enter" ? [{ type: "char", keyCode: "\r", modifiers: [] } as KeySent] : []),
      { type: "keyUp", keyCode, modifiers: [] },
    ]);
  }

  private sendKeys(c: WebContents, keys: KeySent[]): void {
    const real = unsealed(c);
    for (const k of keys) real.sendInputEvent(k);
    const landed =
      c.debugger.isAttached() && !this.pressedFar.has(c)
        ? c.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", button: "none", ...(this.pointer.get(c) ?? { x: 0, y: 0 }) })
        : sleep(LANDED_GUESS_MS);
    this.lands(c, landed);
  }

  async scroll(c: WebContents, by: number): Promise<void> {
    this.lent(c);
    const [w, h] = await inWorld<[number, number]>(c, "[innerWidth, innerHeight]");
    if (await this.scrolledInFrames(c, Math.round(w / 2), Math.round(h / 2), 0, by)) return;
    // Chromium's wheel: a negative delta moves the page down.
    unsealed(c).sendInputEvent({ type: "mouseWheel", x: Math.round(w / 2), y: Math.round(h / 2), deltaX: 0, deltaY: -by, canScroll: true });
  }

  /** `ms`, or until the page says `text` (false if it never did). */
  async wait(c: WebContents, ms: number, text?: string): Promise<boolean> {
    if (text === undefined) {
      await sleep(ms);
      return true;
    }
    this.lent(c);
    const until = Date.now() + ms;
    for (;;) {
      if (c.isDestroyed()) throw new RunCallError("closed");
      if (await askWorld<boolean>(c, hasText(text))) return true;
      if ((await this.placeWords(c).catch(() => [])).some((t) => t.includes(text))) return true;
      if (Date.now() >= until) return false;
      await sleep(Math.min(POLL_MS, Math.max(0, until - Date.now())));
    }
  }

  /** What the tab shows, as the agent gets it: a JPEG, and its size. A tab
   *  the page doesn't draw (`visibility: hidden`, off the page) has none: the
   *  capture fails, or never comes. */
  async shot(c: WebContents): Promise<{ jpeg: string; w: number; h: number }> {
    this.lent(c);
    // A frame from another site, in a tab nobody is looking at, draws only
    // while it is captured: the first picture or two are of what it showed
    // before (12-28), and aren't the answer.
    if ((await this.farFrames(c)).length) for (let i = 0; i < STALE_SHOTS; i++) await within(SHOT_MS, unsealed(c).capturePage(undefined, { stayHidden: true, stayAwake: true }));
    const img = await Promise.race([
      unsealed(c)
        .capturePage(undefined, { stayHidden: true, stayAwake: true })
        .catch(() => null),
      sleep(SHOT_MS).then(() => null),
    ]);
    if (!img || img.isEmpty()) throw new RunCallError("failed", NOT_DRAWN);
    const size = img.getSize();
    const small = size.width > SHOT_WIDTH ? img.resize({ width: SHOT_WIDTH, quality: "good" }) : img;
    const out = small.getSize();
    return { jpeg: small.toJPEG(SHOT_QUALITY).toString("base64"), w: out.width, h: out.height };
  }

  /** One command of the fixed list (plan.ts `CDP_ALLOWED`). */
  cdp(c: WebContents, method: string, params: Record<string, unknown>): Promise<unknown> {
    return method.startsWith("Input.") ? this.inTurn(c, () => this.command(c, method, params)) : this.command(c, method, params);
  }

  private async command(c: WebContents, method: string, params: Record<string, unknown>): Promise<unknown> {
    if (!CDP_ALLOWED.has(method)) throw new RunCallError("refused", `${method} isn't on the list (Accessibility.*, Page.getLayoutMetrics, Input.*): a program runs no script in a page, tab.look() and tab.read() say what is there`);
    const takes = TAKES_KEYBOARD.has(`${method} ${params.type}`);
    if (takes) await this.clear(c);
    this.lent(c);
    if (CDP_TYPING.has(method)) await this.notInPassword(c);
    if (!c.debugger.isAttached()) throw new RunCallError("failed", "the tab has no protocol now (DevTools is open on it?)");
    let session: string | undefined;
    if (method === "Input.insertText") {
      await this.insert(c, typeof params.text === "string" ? params.text : "");
      return {};
    }
    if (method === "Input.dispatchKeyEvent") {
      session = this.pressedFar.get(c);
      if (!session) {
        const keys = keysSent(params, KEY_CODES);
        if (!keys) throw new RunCallError("failed", "that names no key: give key, and text for one that types");
        this.sendKeys(c, keys);
        return {};
      }
    }
    if (method === "Input.dispatchMouseEvent" && params.type === "mouseWheel" && typeof params.x === "number" && typeof params.y === "number") {
      const dx = typeof params.deltaX === "number" ? params.deltaX : 0;
      const dy = typeof params.deltaY === "number" ? params.deltaY : 0;
      if (await this.scrolledInFrames(c, params.x, params.y, dx, dy)) return {};
    }
    if (method === "Input.dispatchMouseEvent" && PRESS_TYPES.has(params.type) && typeof params.x === "number" && typeof params.y === "number") {
      const at = await this.frameAt(c, params.x, params.y);
      if (params.type === "mousePressed") this.pressed(c, at);
      if (at.session) {
        session = at.session;
        params = { ...params, x: at.x, y: at.y };
      } else this.pointer.set(c, { x: params.x as number, y: params.y as number });
    }
    let asked: Promise<unknown> = Promise.resolve();
    const send = () => {
      asked = c.debugger.sendCommand(method, params, session) as Promise<unknown>;
      if (method.startsWith("Input.")) this.lands(c, asked);
      return asked;
    };
    if (takes) await this.keyboard.keep(c, send);
    else send();
    const answer = await asked;
    const json = JSON.stringify(answer ?? null);
    if (json.length > MAX_ANSWER) throw new RunCallError("failed", `the answer is ${json.length} characters, past ${MAX_ANSWER}`);
    return answer ?? null;
  }
}
