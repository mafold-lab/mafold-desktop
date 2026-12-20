// An agent using one site tab (cap `site-agent`): the person says yes in the
// shell's own dialog, then the shell reads that tab and acts in it with real
// input for the page, which draws the agent's cursor and passes the agent's
// steps along (mafold-web lib/agentTabs.ts). The page can't do any of this to a
// site by itself — the tag's methods are sealed (sites.ts) — and a card runs in
// the page's realm, so everything the page asks for here is checked again:
// the tab must be a site on the main window's page, the grant must be live,
// and the keyboard must not be in a password field. Nor is a mafold.com page
// signed in with the person's own account (siteSignIn.ts) read or used: there
// the agent would be the person.

import { dialog, type WebContents } from "electron";

import { RateLimit } from "./limits";
import { log } from "./log";
import { decideSiteNavigation, originOf } from "./policy";
import type { Shell } from "./shell";
import { pageSite, unsealed } from "./sites";
import { showsLentMafold } from "./siteSignIn";
import type { SiteAgentAct, SiteAgentActResult, SiteAgentBox, SiteAgentKey, SiteAgentLook } from "../shared/desktopHost.generated";

/** The scripts run in a world of their own: the site's scripts can't see the
 *  refs, or replace what the scripts call. */
const WORLD = 1999;
/** The person's own input in the tab this soon after the agent's is the
 *  agent's still (the input path reports both the same way). */
const OWN_ECHO_MS = 250;
/** How wide a `shot` is at most, and how it is squeezed: it travels to the
 *  agent inside a message's state, which holds 64 KB a person. */
const SHOT_WIDTH = 720;
const SHOT_QUALITY = 55;
/** What a `look` says on a mafold.com page signed in as the person. */
export const LENT_TEXT = "This is Mafold, signed in as the person: an agent doesn't read or use it. Ask the person, or go to another site.";

export const KEY_CODES: Record<SiteAgentKey, string> = {
  Enter: "Enter",
  Tab: "Tab",
  Escape: "Escape",
  Backspace: "Backspace",
  Delete: "Delete",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Home: "Home",
  End: "End",
  Space: "Space",
};

/** What a person can press or type in, as a selector. */
export const PRESSABLE = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=textbox],[contenteditable=""],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"])';

/** What a thing is called, as the person reading the page would say it: its
 *  `aria-label`, the words that label it (`aria-labelledby`, or a `<label>`
 *  around it or `for` it — httpbin's form, 12-20: 5 of 13 fields had no name
 *  without it), its title, its words, its placeholder, its alt; a field with
 *  none of these, its `name`. A label's words are its own, not those of the
 *  field in it (a `<select>`'s options). A password field never says its
 *  words, only what labels it. A function, as source, for the scripts below
 *  and pageApi.ts's. */
export const NAME_JS = `((e) => {
  const tag = e.tagName, field = tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA";
  const own = (l) => {
    let s = "";
    const w = (l.ownerDocument || document).createTreeWalker(l, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) if (!n.parentElement || !n.parentElement.closest("select,textarea,script,style")) s += " " + n.data;
    return s;
  };
  const root = e.getRootNode && e.getRootNode().getElementById ? e.getRootNode() : e.ownerDocument || document;
  const by = (e.getAttribute("aria-labelledby") || "").split(/\\s+/).map((id) => id && root.getElementById(id)).filter(Boolean).map(own).join(" ");
  const labels = field && e.labels ? [...e.labels].map(own).join(" ") : "";
  const pressed = tag === "INPUT" && /^(submit|button|reset)$/.test(e.type) ? e.value : "";
  const words = field ? pressed : e.innerText;
  const said = [e.getAttribute("aria-label"), by, labels, e.getAttribute("title"), words, e.getAttribute("placeholder"), e.getAttribute("alt"), field ? e.getAttribute("name") : ""]
    .map((s) => String(s || "").replace(/\\s+/g, " ").trim()).find((s) => s);
  return said || "";
})`;

/** Everything a person can press or type in, as a function, as source: in
 *  the document, in each open shadow root (Reddit's search box, 12-20), and in
 *  each frame of the same origin, in order. A frame of another origin is
 *  pageApi.ts's to reach (the protocol), and a closed shadow root nobody's. */
export const PRESSABLES_JS = `(() => {
  const sel = ${JSON.stringify(PRESSABLE)}, out = [];
  const walk = (root) => {
    const w = (root.ownerDocument || root).createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let e = w.nextNode(); e && out.length < 5000; e = w.nextNode()) {
      if (e.matches(sel)) out.push(e);
      if (e.shadowRoot) walk(e.shadowRoot);
      if (e.tagName === "IFRAME" || e.tagName === "FRAME") {
        let d = null;
        try { d = e.contentDocument; } catch {}
        if (d && d.documentElement) walk(d.documentElement);
      }
    }
  };
  if (document.documentElement) walk(document.documentElement);
  return out;
})`;

/** Where a thing is in this frame's viewport, as a function, as source: in a
 *  frame of the same origin, plus where that frame's page is. */
export const BOX_JS = `((e) => {
  const r = e.getBoundingClientRect();
  let x = r.left, y = r.top;
  for (let v = e.ownerDocument.defaultView, i = 0; v && v !== window && i < 16; i++) {
    let f = null;
    try { f = v.frameElement; } catch {}
    if (!f) break;
    const b = f.getBoundingClientRect(), s = f.ownerDocument.defaultView.getComputedStyle(f);
    x += b.left + f.clientLeft + (parseFloat(s.paddingLeft) || 0);
    y += b.top + f.clientTop + (parseFloat(s.paddingTop) || 0);
    v = f.ownerDocument.defaultView;
  }
  return { x, y, w: r.width, h: r.height };
})`;

/** What can be acted on, read in the site's own document — its open shadow
 *  roots and its frames of the same origin too (`PRESSABLES_JS`). Refs stay in
 *  the world's `__mfRefs` for `locate`. A password field says it is one,
 *  never what is in it. */
export const LOOK_SCRIPT = `(() => {
  const vw = innerWidth, vh = innerHeight, refs = new Map(), items = [];
  const clean = (s) => String(s || "").replace(/\\s+/g, " ").trim().slice(0, 80);
  const name = ${NAME_JS}, box = ${BOX_JS};
  for (const el of ${PRESSABLES_JS}()) {
    const own = el.ownerDocument.defaultView, mine = el.getBoundingClientRect();
    // Near enough to its own frame's view to matter; then where it is in this one.
    if (mine.width < 1 || mine.height < 1 || mine.bottom < -own.innerHeight || mine.top > own.innerHeight * 3 || mine.right < 0 || mine.left > own.innerWidth) continue;
    const b = box(el), r = { left: b.x, top: b.y, width: b.w, height: b.h, right: b.x + b.w, bottom: b.y + b.h };
    if (r.bottom < -vh || r.top > vh * 3 || r.right < 0 || r.left > vw) continue;
    const cs = own.getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) continue;
    const tag = el.tagName;
    const pw = tag === "INPUT" && el.type === "password";
    const role = el.getAttribute("role") || (tag === "A" ? "link" : tag === "BUTTON" ? "button" : tag === "INPUT" ? (pw ? "password" : el.type || "text") : tag === "SELECT" ? "select" : tag === "TEXTAREA" ? "textbox" : tag === "SUMMARY" ? "summary" : "clickable");
    const said = name(el);
    const ticks = tag === "INPUT" && (el.type === "checkbox" || el.type === "radio");
    const shown = pw || (tag === "INPUT" && /^(submit|button|reset|image)$/.test(el.type)) ? "" : ticks ? (el.checked ? "checked" : "") : (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") && el.value;
    const value = shown ? " = " + clean(shown) : "";
    const ref = "e" + (refs.size + 1);
    refs.set(ref, el);
    const item = { ref, role, name: clean(said) + value, x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
    if (r.bottom < 0 || r.top > vh) item.off = true;
    items.push(item);
    if (items.length >= 300) break;
  }
  window.__mfRefs = refs;
  const text = (document.body ? document.body.innerText : "").replace(/[ \\t]+/g, " ").replace(/\\n\\s*\\n+/g, "\\n").slice(0, 4000);
  return { url: location.href, title: document.title, w: vw, h: vh, items, text };
})()`;

/** A thing from the last look, or the first whose words match: scrolled into
 *  view, and where it is now. */
export const locateScript = (ref: string): string => `(() => {
  const want = ${JSON.stringify(ref)}, refs = window.__mfRefs || new Map();
  let el = refs.get(want);
  if (!el || !el.isConnected) {
    const said = ${NAME_JS};
    const all = [...refs.values()].filter((e) => e.isConnected);
    el = all.find((e) => said(e) === want) || all.find((e) => said(e).startsWith(want + " ")) || all.find((e) => said(e).includes(want));
  }
  if (!el) return null;
  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const r = (${BOX_JS})(el);
  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };
})()`;

/** Whether the keyboard is in a password field of this frame. */
const PASSWORD_SCRIPT = `(() => { const a = document.activeElement; return !!(a && document.hasFocus() && a.tagName === "INPUT" && a.type === "password"); })()`;

interface Grant {
  contents: WebContents;
  agent: string;
  /** Until when the person's input is the agent's own (OWN_ECHO_MS). */
  ownUntil: number;
}

export class SiteAgents {
  private grants = new Map<string, Grant>();
  private asking = false;
  private asks = new RateLimit(1500);

  constructor(
    private shell: Shell,
    private confirm: (agent: string, site: string) => Promise<boolean>,
  ) {}

  private live(id: string): Grant | null {
    const g = this.grants.get(id);
    if (!g) return null;
    if (g.contents.isDestroyed()) {
      this.drop(id);
      return null;
    }
    return g;
  }

  async grant(tab: number, agent: string): Promise<string | null> {
    const contents = pageSite(this.shell, tab);
    if (!contents) return null;
    // One question at a time, and not one after another: a card can ask too.
    if (this.asking || !this.asks.allow("grant", Date.now())) return null;
    for (const [id, g] of this.grants) if (g.contents === contents && g.agent === agent) return id;
    const origin = originOf(contents.getURL());
    const site = origin ? new URL(origin).host : contents.getURL().slice(0, 80);
    this.asking = true;
    let yes = false;
    try {
      yes = await this.confirm(agent, site);
    } finally {
      this.asking = false;
    }
    if (!yes || contents.isDestroyed()) return null;
    const id = crypto.randomUUID();
    this.grants.set(id, { contents, agent, ownUntil: 0 });
    contents.once("destroyed", () => this.drop(id));
    log("site agent granted:", agent, site);
    return id;
  }

  end(id: string): void {
    if (this.grants.has(id)) this.drop(id);
  }

  /** The page stopped listening (it reloaded, or went): nobody draws the
   *  agent or its Stop any more, so nothing it was granted stays. */
  endAll(): void {
    for (const id of [...this.grants.keys()]) this.drop(id);
  }

  private drop(id: string): void {
    this.grants.delete(id);
    this.shell.emit("site-agent", JSON.stringify({ grant: id, kind: "ended" }));
  }

  /** The person pressed something in a site: news to whoever uses that tab. */
  input(contents: WebContents): void {
    const now = Date.now();
    for (const [id, g] of this.grants) {
      if (g.contents !== contents || now < g.ownUntil) continue;
      this.shell.emit("site-agent", JSON.stringify({ grant: id, kind: "input" }));
    }
  }

  async look(id: string, shot: boolean): Promise<SiteAgentLook | null> {
    const g = this.live(id);
    if (!g) return null;
    if (showsLentMafold(this.shell, g.contents)) return { url: g.contents.getURL(), title: g.contents.getTitle(), w: 0, h: 0, items: [], text: LENT_TEXT };
    const real = unsealed(g.contents);
    const seen = (await real.executeJavaScriptInIsolatedWorld(WORLD, [{ code: LOOK_SCRIPT }])) as SiteAgentLook;
    if (!seen || typeof seen !== "object") return null;
    if (shot) {
      const img = await real.capturePage();
      const size = img.getSize();
      const small = size.width > SHOT_WIDTH ? img.resize({ width: SHOT_WIDTH, quality: "good" }) : img;
      seen.shot = `data:image/jpeg;base64,${small.toJPEG(SHOT_QUALITY).toString("base64")}`;
    }
    return seen;
  }

  async locate(id: string, ref: string): Promise<SiteAgentBox | null> {
    const g = this.live(id);
    if (!g || showsLentMafold(this.shell, g.contents)) return null;
    const box = (await unsealed(g.contents).executeJavaScriptInIsolatedWorld(WORLD, [{ code: locateScript(ref) }])) as SiteAgentBox | null;
    return box && typeof box.x === "number" ? box : null;
  }

  async act(id: string, act: SiteAgentAct): Promise<SiteAgentActResult> {
    const g = this.live(id);
    if (!g) return { ok: false, error: "ended" };
    const c = g.contents;
    // `goto` takes the tab away from it, so that one still goes.
    if (!("goto" in act) && showsLentMafold(this.shell, c)) return { ok: false, error: "mafold" };
    const real = unsealed(c);
    const own = () => {
      g.ownUntil = Date.now() + OWN_ECHO_MS;
    };
    try {
      if ("click" in act) {
        const { x, y } = act.click;
        own();
        c.focus();
        real.sendInputEvent({ type: "mouseMove", x, y });
        real.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
        real.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
        own();
      } else if ("type" in act) {
        if (await this.inPassword(c)) return { ok: false, error: "password" };
        own();
        await real.insertText(act.type);
        own();
      } else if ("key" in act) {
        if (await this.inPassword(c)) return { ok: false, error: "password" };
        const keyCode = KEY_CODES[act.key];
        own();
        real.sendInputEvent({ type: "keyDown", keyCode });
        if (act.key === "Enter") real.sendInputEvent({ type: "char", keyCode: "\r" });
        real.sendInputEvent({ type: "keyUp", keyCode });
        own();
      } else if ("scroll" in act) {
        const [w, h] = await real.executeJavaScriptInIsolatedWorld(WORLD, [{ code: "[innerWidth, innerHeight]" }]) as [number, number];
        own();
        // Chromium's wheel: a negative delta moves the page down.
        real.sendInputEvent({ type: "mouseWheel", x: Math.round(w / 2), y: Math.round(h / 2), deltaX: 0, deltaY: -act.scroll, canScroll: true });
        own();
      } else {
        if (decideSiteNavigation(act.goto) !== "allow") return { ok: false, error: "refused" };
        own();
        await c.loadURL(act.goto).catch(() => undefined);
      }
      return { ok: true };
    } catch (err) {
      log("site agent act failed:", String(err));
      return { ok: false, error: "failed" };
    }
  }

  /** The keyboard in a password field of any frame of the site. A frame that
   *  can't say counts as one: nothing is typed on a guess. */
  private async inPassword(c: WebContents): Promise<boolean> {
    for (const frame of c.mainFrame.framesInSubtree) {
      try {
        if (await frame.executeJavaScript(PASSWORD_SCRIPT)) return true;
      } catch {
        if (frame === c.mainFrame) return true;
      }
    }
    return false;
  }
}

/** The shell's own dialog: its words, not the page's (`frozen`). */
export function siteAgentConfirm(shell: Shell): (agent: string, site: string) => Promise<boolean> {
  return async (agent, site) => {
    const test = shell.cfg.test?.confirm;
    if (test) return test === "yes";
    const f = (k: string) => shell.strings.frozen(k, { agent: `@${agent}`, site });
    shell.showWindow();
    const options = {
      type: "question" as const,
      message: f("desktop.siteAgent.ask"),
      detail: f("desktop.siteAgent.detail"),
      buttons: [f("desktop.siteAgent.allow"), f("desktop.siteAgent.deny")],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    };
    const win = shell.window;
    const r = await (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
    return r.response === 0;
  };
}
