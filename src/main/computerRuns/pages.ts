// What the shell draws for a computer run, as documents: the bar at the top of
// the screen while an agent works in the person's apps, and the panel that
// asks for the two macOS settings it needs. Pure, words and all: windows.ts
// shows them. A press is a navigation to `mafold-cu:<act>`, which the window
// refuses and hears (as the shell's own window buttons do, shellLights.ts).

/** The person's hands, from the bar and from the panel. */
export const COMPUTER_ACTS = ["take", "hand", "stop", "yes", "no", "always", "accessibility", "screen", "cancel", "go"] as const;
export type ComputerAct = (typeof COMPUTER_ACTS)[number];

const SCHEME = "mafold-cu:";
export const readComputerAct = (url: string): ComputerAct | null => COMPUTER_ACTS.find((a) => url === `${SCHEME}${a}`) ?? null;

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The room around the bar for its shadow. */
export const BAR_MARGIN = 16;
export const BAR_HEIGHT = 34;
/** The widest it grows, the room included. */
export const BAR_MAX = 520;

const page = (title: string, css: string, body: string): string =>
  `data:text/html;charset=utf-8,${encodeURIComponent(
    `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https: data:"><title>${esc(title)}</title><style>
:root{color-scheme:light dark;--tx:#1a1a1a;--mt:#66666b;--pn:#fafafc;--fill:rgba(0,0,0,.06);--bd:rgba(0,0,0,.1);--ok:#1f9d45;--line:rgba(0,0,0,.16);--ac:#2ea06b;--on:#fff}
@media(prefers-color-scheme:dark){:root{--tx:#f0f0f0;--mt:#a5a5ab;--pn:#2c2c2f;--fill:rgba(255,255,255,.1);--bd:rgba(255,255,255,.11);--ok:#41c869;--line:rgba(255,255,255,.2)}}
*{box-sizing:border-box}html,body{margin:0;background:transparent}
body{font:13px/18px -apple-system,system-ui,"Segoe UI","PingFang SC",sans-serif;color:var(--tx);-webkit-user-select:none;cursor:default;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none;cursor:default;-webkit-user-drag:none}
${css}</style></head><body>${body}</body></html>`,
  )}`;

export interface BarState {
  name: string;
  /** The agent's picture, where the page gave one. */
  image: string;
  accent: string;
  onAccent: string;
  /** Who has the app now: the agent; the person, who took it; or the person,
   *  whom the agent asked. `take` there is for an app they can't see: "" for
   *  one they can. */
  who: "agent" | "you" | "asked";
  /** The whole line, and what of it is bold. */
  words: string;
  bold: string;
  take: string;
  hand: string;
  stop: string;
}

const COLOR_RE = /^#[0-9a-f]{6}$/i;
const colour = (v: string, or: string): string => (COLOR_RE.test(v) ? v : or);
const bold = (words: string, name: string): string => {
  const at = name ? words.indexOf(name) : -1;
  return at < 0 ? esc(words) : `${esc(words.slice(0, at))}<b>${esc(name)}</b>${esc(words.slice(at + name.length))}`;
};

/** The bar: the agent's face, what it is doing where, and Take over / Hand
 *  back and Stop. */
export function barPage(s: BarState): string {
  const face = /^https:\/\//.test(s.image) ? `<img src="${esc(s.image)}" alt="" draggable="false">` : `<i>${esc([...s.name][0]?.toUpperCase() ?? "")}</i>`;
  const take = s.take && s.who !== "you" ? `<a class="bt" role="button" href="${SCHEME}take">${esc(s.take)}</a>` : "";
  const act = take + (s.who === "agent" ? "" : `<a class="bt p" role="button" href="${SCHEME}hand">${esc(s.hand)}</a>`);
  return page(
    s.words,
    `:root{--ac:${colour(s.accent, "#2ea06b")};--on:${colour(s.onAccent, "#ffffff")}}
html,body{overflow:hidden}body{padding:${BAR_MARGIN}px;width:max-content;max-width:${BAR_MAX}px}
#b{display:flex;align-items:center;gap:7px;height:${BAR_HEIGHT}px;padding:0 4px 0 5px;border-radius:${BAR_HEIGHT / 2}px;background:var(--pn);box-shadow:0 4px 14px rgba(0,0,0,.26),0 0 0 .5px var(--line);font-size:12.5px}
#w{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}#w b{font-weight:600}
#f{position:relative;width:24px;height:24px;flex:none;display:grid;place-items:center}
#f img,#f i{width:18px;height:18px;border-radius:50%;object-fit:cover;display:grid;place-items:center;background:var(--ac);color:var(--on);font:600 11px/1 -apple-system,system-ui,sans-serif}
#f:after{content:"";position:absolute;inset:0;border-radius:50%;border:1.5px solid var(--ac)}
.agent #f:after{animation:p 1.4s ease-in-out infinite}@keyframes p{50%{opacity:.3}}
.bt{flex:none;height:26px;line-height:26px;padding:0 11px;border-radius:13px;background:var(--fill);font-weight:500;white-space:nowrap}
.bt.p{background:var(--ac);color:var(--on);font-weight:600}.bt:hover{filter:brightness(.93)}.bt:first-of-type{margin-left:5px}
@media(prefers-reduced-motion:reduce){*{animation:none!important}}`,
    `<div id="b" class="${s.who}" role="status" aria-label="${esc(s.words)}"><span id="f">${face}</span><span id="w" title="${esc(s.words)}">${bold(s.words, s.bold)}</span>${act}<a class="bt" role="button" href="${SCHEME}stop">${esc(s.stop)}</a></div>`,
  );
}

/** The question before a press that sends, pays or deletes; or before an app is
 *  lent at all. */
export interface CareState {
  name: string;
  image: string;
  accent: string;
  onAccent: string;
  title: string;
  /** What a yes gives, where an app itself is asked for: nothing else then. */
  about?: string;
  /** The app, and the window in it. */
  where: string;
  /** What was written, or what is pressed. */
  what: string;
  /** The window's picture around the press, and where in it the press lands
   *  (0–1); none for a key. */
  picture: string;
  at: { x: number; y: number } | null;
  no: string;
  yes: string;
  /** "Always, in this app": for Return only. */
  always: string;
}

export const CARE_WIDTH = 300;

/** The question, in the bar's place: what goes out, from where, with the
 *  window as it is, and the two answers. */
export function carePage(s: CareState): string {
  const face = /^https:\/\//.test(s.image) ? `<img src="${esc(s.image)}" alt="" draggable="false">` : `<i>${esc([...s.name][0]?.toUpperCase() ?? "")}</i>`;
  const pct = (n: number) => `${(Math.min(1, Math.max(0, n)) * 100).toFixed(1)}%`;
  const pic = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(s.picture)
    ? `<div id="p"><img src="${s.picture}" alt="" draggable="false">${s.at ? `<u style="left:${pct(s.at.x)};top:${pct(s.at.y)}"></u>` : ""}</div>`
    : "";
  return page(
    s.title,
    `:root{--ac:${colour(s.accent, "#2ea06b")};--on:${colour(s.onAccent, "#ffffff")}}
html,body{overflow:hidden}body{padding:${BAR_MARGIN}px;width:${CARE_WIDTH + 2 * BAR_MARGIN}px}
#b{border-radius:18px;padding:12px;background:var(--pn);box-shadow:0 4px 14px rgba(0,0,0,.26),0 0 0 .5px var(--line)}
#h{display:flex;align-items:center;gap:8px;font-weight:600}
#h img,#h i{width:22px;height:22px;flex:none;border-radius:50%;object-fit:cover;display:grid;place-items:center;background:var(--ac);color:var(--on);font:600 12px/1 -apple-system,system-ui,sans-serif}
#q{margin:10px 0;padding:8px 10px;border-radius:10px;background:var(--fill)}#q small{display:block;font-size:12px;color:var(--mt);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#q p{margin:0;max-height:90px;overflow:hidden;white-space:pre-wrap;overflow-wrap:anywhere}
#t{margin:8px 0 12px;color:var(--mt);font-size:12px;line-height:17px}
#p{position:relative;margin-top:8px;border-radius:7px;overflow:hidden;line-height:0;box-shadow:0 0 0 .5px var(--line)}#p img{width:100%;display:block}
#p u{position:absolute;width:26px;height:26px;margin:-13px;border-radius:50%;border:2.5px solid var(--ac);box-shadow:0 0 0 2px #fff,inset 0 0 0 1.5px #fff}
#a{display:flex;flex-wrap:wrap;gap:8px}.bt{flex:1 1 auto;min-width:110px;height:32px;line-height:32px;padding:0 12px;border-radius:16px;text-align:center;background:var(--fill);font-weight:500;white-space:nowrap}
.bt.p{background:var(--ac);color:var(--on);font-weight:600}.bt:hover{filter:brightness(.93)}.bt.w{flex-basis:100%}`,
    `<div id="b" role="dialog" aria-label="${esc(s.title)}"><div id="h">${face}<span>${esc(s.title)}</span></div>${s.about ? `<p id="t">${esc(s.about)}</p>` : `<div id="q"><small>${esc(s.where)}</small>${s.what ? `<p>${esc(s.what)}</p>` : ""}${pic}</div>`}<div id="a"><a class="bt" role="button" href="${SCHEME}no">${esc(s.no)}</a><a class="bt p" role="button" href="${SCHEME}yes">${esc(s.yes)}</a>${s.always ? `<a class="bt w" role="button" href="${SCHEME}always">${esc(s.always)}</a>` : ""}</div></div>`,
  );
}

export interface AccessState {
  accessibility: boolean;
  screen: boolean;
  words: { title: string; body: string; accessibility: string; accessibilityWhy: string; screen: string; screenWhy: string; turnOn: string; on: string; reopen: string; cancel: string; go: string };
}

export const ACCESS_SIZE = { width: 420, height: 300 } as const;

/** The two settings macOS keeps for the person to turn on, each with its state.
 *  Both on: Continue, for when macOS isn't restarting the app (index.ts `access`). */
export function accessPage(s: AccessState): string {
  const w = s.words;
  const row = (on: boolean, act: ComputerAct, name: string, why: string) =>
    `<div class="r"><span><b>${esc(name)}</b><small>${esc(why)}</small></span>${on ? `<em>✓ ${esc(w.on)}</em>` : `<a class="bt" role="button" href="${SCHEME}${act}">${esc(w.turnOn)}</a>`}</div>`;
  return page(
    w.title,
    `body{padding:20px;background:var(--pn);min-height:100vh;display:flex;flex-direction:column}
h1{margin:0 0 4px;font-size:16px;line-height:22px;font-weight:600}p{margin:0 0 12px;color:var(--mt)}
.r{display:flex;align-items:center;gap:12px;min-height:58px;border-top:1px solid var(--bd);padding:8px 0}.r span{flex:1;min-width:0}.r b{display:block;font-weight:600}small{display:block;color:var(--mt);font-size:12px;line-height:16px}
em{font-style:normal;font-weight:500;color:var(--ok);white-space:nowrap}
.bt{flex:none;height:28px;line-height:28px;padding:0 13px;border-radius:14px;background:var(--fill);font-weight:500;white-space:nowrap}.bt:hover{filter:brightness(.93)}
.f{margin-top:auto;padding-top:12px;display:flex;align-items:center;gap:12px;border-top:1px solid var(--bd)}.f p{margin:0;flex:1;font-size:12px;line-height:16px}`,
    `<h1>${esc(w.title)}</h1><p>${esc(w.body)}</p>${row(s.accessibility, "accessibility", w.accessibility, w.accessibilityWhy)}${row(s.screen, "screen", w.screen, w.screenWhy)}<div class="f"><p>${esc(w.reopen)}</p>${s.accessibility && s.screen ? `<a class="bt" role="button" href="${SCHEME}go">${esc(w.go)}</a>` : `<a class="bt" role="button" href="${SCHEME}cancel">${esc(w.cancel)}</a>`}</div>`,
  );
}
