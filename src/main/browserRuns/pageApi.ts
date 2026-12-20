// What a program does in one of its tabs (cap `browser-runs`): siteAgent.ts's
// look and real input, and the DevTools protocol's fixed list (plan.ts
// `CDP_ALLOWED`), through the tab's unsealed methods — the page's own tag
// can do none of it (sites.ts). The rules are siteAgent.ts's too: never a
// password field, never a mafold.com page signed in as the person, and an
// address only where a tab may go. One difference: the tab is in the
// background, so nothing here takes the keyboard from the person's own tab
// (tabs.ts emulates the focus), and asking whether the keyboard is in a
// password field doesn't hang on the tab having it. And a press goes to the
// frame under it, a wheel over a frame from another site scrolls it by script
// (frames.ts): the page holds a tab out of sight in a way an iframe from
// another site gets neither a press nor a wheel through.

import type { WebContents } from "electron";

import { decideSiteNavigation } from "../policy";
import type { Shell } from "../shell";
import { BOX_JS, KEY_CODES, LENT_TEXT, LOOK_SCRIPT, NAME_JS, PRESSABLES_JS } from "../siteAgent";
import { showsLentMafold } from "../siteSignIn";
import { unsealed } from "../sites";
import type { SiteAgentKey, SiteAgentLook } from "../../shared/desktopHost.generated";
import { farFrames, frameOffset, FrameWorlds, framePath, scrollIn, type FarFrame, type FramePoint, type Send } from "./frames";
import { CDP_ALLOWED, CDP_TYPING, LOAD_MS, MAX_ANSWER, MAX_READ, RunCallError } from "./plan";

/** The scripts' world in the tab's top frame (siteAgent.ts uses 1999, siteFreeze.ts 1998). */
const WORLD = 1997;
/** A shot as the agent gets it: wide enough to read, small enough to carry. */
const SHOT_WIDTH = 1280;
const SHOT_QUALITY = 70;
/** How often `wait` looks for its words. */
const POLL_MS = 250;
/** How long a picture may take: one of a tab off the page never comes. */
const SHOT_MS = 5_000;
const NOT_DRAWN = "the tab isn't drawn (the page hides it), so there is nothing to take a picture of";

/** The thing a `click` or a `fill` means, by a ref from the last look or the
 *  words on it — among what the last look saw, then in the page as it is, so
 *  a program needn't look first: scrolled into view, where it is now, and
 *  whether it is a password field. `select`: what is in a field is selected,
 *  for `fill` to write over. */
export const findScript = (target: string, select: boolean): string => `(() => {
  const want = ${JSON.stringify(target)}, refs = window.__mfRefs || new Map();
  let el = refs.get(want);
  if (!el || !el.isConnected) {
    const said = ${NAME_JS};
    const pick = (all) => all.find((e) => said(e) === want) || all.find((e) => said(e).startsWith(want + " ")) || all.find((e) => said(e).includes(want));
    const shown = (e) => { const r = e.getBoundingClientRect(); return r.width >= 1 && r.height >= 1; };
    el = pick([...refs.values()].filter((e) => e.isConnected)) || pick(${PRESSABLES_JS}().filter(shown));
  }
  if (!el) return null;
  const pw = el.tagName === "INPUT" && el.type === "password";
  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  if (${select} && !pw) {
    el.focus();
    if (typeof el.select === "function") el.select();
    else if (el.isContentEditable) { const d = el.ownerDocument, r = d.createRange(); r.selectNodeContents(el); const s = d.defaultView.getSelection(); s.removeAllRanges(); s.addRange(r); }
  }
  const r = (${BOX_JS})(el);
  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h), pw };
})()`;

/** Things a look may list, the tab's frames together. */
const MAX_ITEMS = 300;
/** How long one frame read by the protocol may take to place or to answer:
 *  a frame still loading may never (the scroll probe's Wikipedia, 12-20). */
const FRAME_MS = 3_000;
/** A ref a look gave a thing in a frame it read by the protocol: `f2.e5`. */
const FAR_REF = /^f(\d+)\.(e\d+)$/;

type Box = { x: number; y: number; w: number; h: number; pw: boolean };
/** Where a thing's middle is in the top frame, and in a frame's own session
 *  when it is in one. */
type Found = { x: number; y: number; pw: boolean; in?: FramePoint };

/** A look in a frame read by the protocol — unless the frame around it reads
 *  it already (`about:srcdoc` names another origin to the protocol, 12-20). */
const FAR_LOOK_SCRIPT = `(() => {
  let reached = null;
  try { reached = window.frameElement; } catch {}
  return reached ? null : ${LOOK_SCRIPT};
})()`;

/** The pointer's events of `Input.dispatchMouseEvent` that go to the frame
 *  under them; a wheel over one scrolls it by script (frames.ts). */
const PRESS_TYPES: ReadonlySet<unknown> = new Set(["mousePressed", "mouseReleased", "mouseMoved"]);

/** Whether this frame's keyboard is in a password field, shadow roots
 *  included. Not whether the frame has the focus: a background tab never has. */
export const PASSWORD_SCRIPT = `(() => {
  let a = document.activeElement;
  while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
  return !!(a && a.tagName === "INPUT" && a.type === "password");
})()`;

/** The page's words, as many as a read carries. */
const READ_SCRIPT = `(() => ({ url: location.href, title: document.title, text: (document.body ? document.body.innerText : "").replace(/[ \\t]+/g, " ").replace(/\\n\\s*\\n+/g, "\\n").slice(0, ${MAX_READ}) }))()`;

const hasText = (text: string): string => `(() => !!document.body && document.body.innerText.includes(${JSON.stringify(text)}))()`;

/** `p`, or null once `ms` went by or it failed. */
const within = <T>(ms: number, p: Promise<T>): Promise<T | null> => Promise.race([p.catch(() => null), sleep(ms).then(() => null)]);

const inWorld = async <T>(c: WebContents, code: string): Promise<T> => (await unsealed(c).executeJavaScriptInIsolatedWorld(WORLD, [{ code }])) as T;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The keyboard in a password field of any frame — asked in the scripts'
 *  own world in the top frame, where the site can't answer for it. A frame
 *  that can't say counts as one: nothing is typed on a guess. */
async function inPassword(c: WebContents): Promise<boolean> {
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
  /** Each tab's frames read by the protocol, as its last look numbered them. */
  private readonly looked = new WeakMap<WebContents, FarFrame[]>();
  private readonly worlds = new WeakMap<WebContents, FrameWorlds>();

  constructor(
    private readonly shell: Shell,
    /** The sessions of a held tab's frames from other sites (tabs.ts). */
    private readonly frames: (c: WebContents) => ReadonlyMap<string, string>,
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
    return seen;
  }

  async read(c: WebContents): Promise<{ url: string; title: string; text: string }> {
    this.lent(c);
    return inWorld(c, READ_SCRIPT);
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
      if (box) return { x: Math.round(box.x + box.w / 2), y: Math.round(box.y + box.h / 2), pw: box.pw };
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
    const found: Found = { x: Math.round(mx + at.x), y: Math.round(my + at.y), pw: box.pw };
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
    if (at.session) {
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
        await c.debugger.sendCommand("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 }, at.session);
      return;
    }
    const real = unsealed(c);
    real.sendInputEvent({ type: "mouseMove", x, y });
    real.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
    real.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
  }

  private pressed(c: WebContents, at: FramePoint): void {
    if (at.session) this.pressedFar.set(c, at.session);
    else this.pressedFar.delete(c);
  }

  /** A real press, where the thing is. */
  async click(c: WebContents, target: string): Promise<void> {
    this.lent(c);
    const at = await this.find(c, target, false);
    await this.press(c, at.x, at.y, at.in);
  }

  /** Press a field, and write `text` over what is in it. Never a password
   *  field: refused before it is pressed. */
  async fill(c: WebContents, target: string, text: string): Promise<void> {
    this.lent(c);
    const at = await this.find(c, target, false);
    if (at.pw) throw new RunCallError("password", "that's a password field");
    await this.press(c, at.x, at.y, at.in);
    await this.find(c, target, true);
    if (await inPassword(c)) throw new RunCallError("password", "the keyboard is in a password field");
    if (text) await this.insert(c, text);
    else unsealed(c).sendInputEvent({ type: "keyDown", keyCode: "Backspace" });
  }

  async type(c: WebContents, text: string): Promise<void> {
    this.lent(c);
    if (await inPassword(c)) throw new RunCallError("password", "the keyboard is in a password field");
    await this.insert(c, text);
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

  async key(c: WebContents, key: SiteAgentKey): Promise<void> {
    this.lent(c);
    if (await inPassword(c)) throw new RunCallError("password", "the keyboard is in a password field");
    const real = unsealed(c);
    const keyCode = KEY_CODES[key];
    real.sendInputEvent({ type: "keyDown", keyCode });
    if (key === "Enter") real.sendInputEvent({ type: "char", keyCode: "\r" });
    real.sendInputEvent({ type: "keyUp", keyCode });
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
      if (await inWorld<boolean>(c, hasText(text)).catch(() => false)) return true;
      if (Date.now() >= until) return false;
      await sleep(Math.min(POLL_MS, Math.max(0, until - Date.now())));
    }
  }

  /** What the tab shows, as the agent gets it: a JPEG, and its size. A tab
   *  the page doesn't draw (`visibility: hidden`, off the page) has none: the
   *  capture fails, or never comes. */
  async shot(c: WebContents): Promise<{ jpeg: string; w: number; h: number }> {
    this.lent(c);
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
  async cdp(c: WebContents, method: string, params: Record<string, unknown>): Promise<unknown> {
    if (!CDP_ALLOWED.has(method)) throw new RunCallError("refused", `${method} isn't on the list`);
    this.lent(c);
    if (CDP_TYPING.has(method) && (await inPassword(c))) throw new RunCallError("password", "the keyboard is in a password field");
    if (!c.debugger.isAttached()) throw new RunCallError("failed", "the tab has no protocol now (DevTools is open on it?)");
    let session: string | undefined;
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
      }
    }
    const answer = (await c.debugger.sendCommand(method, params, session)) as unknown;
    const json = JSON.stringify(answer ?? null);
    if (json.length > MAX_ANSWER) throw new RunCallError("failed", `the answer is ${json.length} characters, past ${MAX_ANSWER}`);
    return answer ?? null;
  }
}
