// The scripts a browser run reads and presses a site tab with (cap
// `browser-runs`, browserRuns/pageApi.ts): what a `look` lists and how each
// thing is named and boxed. They run in a world of their own, so the site's
// scripts can't see the refs or replace what they call. A mafold.com page
// signed in as the person (siteSignIn.ts) is never read: there the agent would
// be the person.

import type { SiteAgentKey } from "../shared/desktopHost.generated";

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
 *  each frame of the same origin, in order. A field a press can't land on,
 *  hidden behind its label (an upload button, a drawn checkbox), is that
 *  label. A frame of another origin is pageApi.ts's to reach (the protocol),
 *  and a closed shadow root nobody's. */
export const PRESSABLES_JS = `(() => {
  const sel = ${JSON.stringify(PRESSABLE)}, out = [];
  const unseen = (e) => {
    const r = e.getBoundingClientRect();
    return r.width <= 1 || r.height <= 1 || e.ownerDocument.defaultView.getComputedStyle(e).visibility === "hidden";
  };
  const listed = (e) => e.matches(sel) ? !(e.labels && e.labels.length && unseen(e)) : e.tagName === "LABEL" && !!e.control && unseen(e.control);
  const walk = (root) => {
    const w = (root.ownerDocument || root).createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let e = w.nextNode(); e && out.length < 5000; e = w.nextNode()) {
      if (listed(e)) out.push(e);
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
    // A label that stands for its hidden field is that field to press.
    const on = (el.tagName === "LABEL" && el.control) || el, tag = on.tagName;
    const pw = tag === "INPUT" && on.type === "password";
    const role = el.getAttribute("role") || (tag === "A" ? "link" : tag === "BUTTON" ? "button" : tag === "INPUT" ? (pw ? "password" : on.type || "text") : tag === "SELECT" ? "select" : tag === "TEXTAREA" ? "textbox" : tag === "SUMMARY" ? "summary" : "clickable");
    const said = name(el);
    const ticks = tag === "INPUT" && (on.type === "checkbox" || on.type === "radio");
    const shown = pw || (tag === "INPUT" && /^(submit|button|reset|image)$/.test(on.type)) ? "" : ticks ? (on.checked ? "checked" : "") : (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") && on.value;
    const value = shown ? " = " + clean(shown) : "";
    const ref = "e" + (refs.size + 1);
    refs.set(ref, el);
    const item = { ref, role, name: clean(said) + value, x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
    if (r.bottom < 0 || r.top > vh) item.off = true;
    if (tag === "SELECT") {
      item.options = [...on.options].slice(0, 40).map((o) => clean(o.label));
      if (on.options.length > 40) item.options.push("… " + (on.options.length - 40) + " more");
    }
    items.push(item);
    if (items.length >= 300) break;
  }
  window.__mfRefs = refs;
  const text = (document.body ? document.body.innerText : "").replace(/[ \\t]+/g, " ").replace(/\\n\\s*\\n+/g, "\\n").slice(0, 4000);
  return { url: location.href, title: document.title, w: vw, h: vh, items, text };
})()`;
