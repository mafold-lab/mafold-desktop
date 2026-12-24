// Windows' minimize / maximize / close where the shell draws them itself
// (windowsBar.ts): the strip's measures and its document. No
// Electron here (tested in test/windowsBar.spec.ts).
//
// The page draws them (mafold-web WindowCaption.tsx, cap `window-caption`; ops
// 12-23, 28 high and near Windows' own size: «C这个试试»), and
// these are the same three in the same places, for when no page does: it is
// still loading, it can't be reached, its renderer died, or it is a web older
// than the strip.
//
// The document runs no script: the buttons are links the shell answers
// (shellLightsPlan.ts), and what changes — square or round, the middle button's
// picture — is one style sheet put in anew.

import { LIGHT_ORIGIN, type LightLabels } from "./shellLightsPlan";

/** The page's own (WindowCaption.tsx): the strip, a button, how much
 *  wider ✕ is, on its right, while the window's corner is round. */
export const WINDOWS_BAR = { height: 28, button: 46, right: 11 } as const;
/** The Desk's: as tall as its page's row of tabs, whose centre line the three
 *  share (AppPage.tsx `CAPTION_ROW_TOP`; ops 12-23). */
export const DESK_BAR_HEIGHT = 44;

export interface BarState {
  /** Maximized, snapped or full screen: ✕ reaches the window's corner. */
  flat: boolean;
  /** The middle button puts the window back. */
  zoomed: boolean;
}

export const barCss = (s: BarState): string =>
  `:root{--at:${s.flat ? 0 : WINDOWS_BAR.right}px!important;--max:${s.zoomed ? "none" : "block"}!important;--back:${s.zoomed ? "block" : "none"}!important}`;

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const glyph = (cls: string, d: string) => `<svg class="${cls}" viewBox="0 0 10 10"><path d="${d}"/></svg>`;

export const barDocument = (labels: LightLabels, height: number = WINDOWS_BAR.height): string => {
  const button = (action: string, label: string, inside: string) => `<a href="${LIGHT_ORIGIN}${action}" class="${action}" title="${attr(label)}" aria-label="${attr(label)}">${inside}</a>`;
  return (
    "data:text/html;charset=utf-8," +
    encodeURIComponent(
      `<!doctype html><html><head><meta charset="utf-8">` +
        `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">` +
        `<style>` +
        `:root{color-scheme:light dark;--at:${WINDOWS_BAR.right}px;--max:block;--back:none;--text:#1a1a1a}` +
        `@media (prefers-color-scheme:dark){:root{--text:#f0f0f0}}` +
        `html,body{margin:0;height:100%;overflow:hidden;background:transparent;cursor:default;-webkit-user-select:none;user-select:none}` +
        `body{-webkit-app-region:drag}` +
        `nav{position:absolute;top:0;right:0;display:flex}` +
        `a{width:${WINDOWS_BAR.button}px;height:${height}px;display:grid;place-items:center;color:var(--text);cursor:default;outline-offset:-1px;-webkit-user-drag:none;-webkit-app-region:no-drag}` +
        `a:hover{background:color-mix(in srgb,var(--text) 14%,transparent)}a.close:hover{background:#c42b1c;color:#fff}` +
        // ✕ runs on to the window's edge, its picture where it was.
        `a.close{box-sizing:border-box;width:calc(${WINDOWS_BAR.button}px + var(--at));padding-right:var(--at)}` +
        `svg{width:10px;height:10px;fill:none;stroke:currentColor;stroke-width:1}.max{display:var(--max)}.back{display:var(--back)}` +
        `</style></head><body><nav>` +
        button("minimize", labels.minimize, glyph("", "M0 5.5h10")) +
        button("zoom", labels.zoom, glyph("max", "M2 .5h6a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-6a1.5 1.5 0 0 1-1.5-1.5v-6a1.5 1.5 0 0 1 1.5-1.5z") + glyph("back", "M2 2.5h4a1.5 1.5 0 0 1 1.5 1.5v4a1.5 1.5 0 0 1-1.5 1.5h-4a1.5 1.5 0 0 1-1.5-1.5v-4a1.5 1.5 0 0 1 1.5-1.5zM2.8.5h4.2a2.5 2.5 0 0 1 2.5 2.5v4.2")) +
        button("close", labels.close, glyph("", "m.5.5 9 9m0-9-9 9")) +
        `</nav></body></html>`,
    )
  );
};
