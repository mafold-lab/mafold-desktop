// Windows' minimize / maximize / close where the shell draws them itself in the
// main window (windowsBar.ts): the strip's measures and its document. No
// Electron here (tested in test/windowsBar.spec.ts).
//
// The page draws them (mafold-web WindowCaption.tsx, cap `window-caption`; ops
// 12-23: «透明, 高度12px, 从top pill顶往上12px就要到main window的顶部»), and
// these are the same three in the same places, for when no page does: it is
// still loading, it can't be reached, its renderer died, or it is a web older
// than the strip.
//
// The document runs no script: the buttons are links the shell answers
// (shellLightsPlan.ts), and what changes — square or round, the middle button's
// picture — is one style sheet put in anew.

import { LIGHT_ORIGIN, type LightLabels } from "./shellLightsPlan";

/** The page's own (WindowCaption.tsx): the strip, a button, how far in from the
 *  window's right side ✕ ends while its corner is round. */
export const WINDOWS_BAR = { height: 12, button: 36, right: 16 } as const;

export interface BarState {
  /** Maximized, snapped or full screen: ✕ reaches the window's corner. */
  flat: boolean;
  /** The middle button puts the window back. */
  zoomed: boolean;
}

export const barCss = (s: BarState): string =>
  `:root{--at:${s.flat ? 0 : WINDOWS_BAR.right}px!important;--max:${s.zoomed ? "none" : "block"}!important;--back:${s.zoomed ? "block" : "none"}!important}`;

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const glyph = (cls: string, d: string) => `<svg class="${cls}" viewBox="0 0 8 8"><path d="${d}"/></svg>`;

export const barDocument = (labels: LightLabels): string => {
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
        `nav{position:absolute;top:0;right:var(--at);display:flex}` +
        `a{width:${WINDOWS_BAR.button}px;height:${WINDOWS_BAR.height}px;display:grid;place-items:center;color:var(--text);border-radius:0 0 6px 6px;cursor:default;outline-offset:-1px;-webkit-user-drag:none;-webkit-app-region:no-drag}` +
        `a:hover{background:color-mix(in srgb,var(--text) 14%,transparent)}a.close:hover{background:#c42b1c;color:#fff}` +
        `svg{width:8px;height:8px;fill:none;stroke:currentColor;stroke-width:1}.max{display:var(--max)}.back{display:var(--back)}` +
        `</style></head><body><nav>` +
        button("minimize", labels.minimize, glyph("", "M0 4.5h8")) +
        button("zoom", labels.zoom, glyph("max", "M1.75.5h4.5A1.25 1.25 0 0 1 7.5 1.75v4.5A1.25 1.25 0 0 1 6.25 7.5h-4.5A1.25 1.25 0 0 1 .5 6.25v-4.5A1.25 1.25 0 0 1 1.75.5z") + glyph("back", "M1.5 2.5h3a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1zM2.5.5h3a2 2 0 0 1 2 2v3")) +
        button("close", labels.close, glyph("", "m.75.75 6.5 6.5m0-6.5-6.5 6.5")) +
        `</nav></body></html>`,
    )
  );
};
