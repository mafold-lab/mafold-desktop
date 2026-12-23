// Windows' title bar (windowsBar.ts): its measures, its document, and what of
// it changes. No Electron here (tested in test/windowsBar.spec.ts).
//
// ops 12-23, from a mock-up he tuned himself: a strip pressed under the main
// window, sticking out above it by half a top pill, 3 in on each side, 32
// round, on the pills' glass at 15% see-through. The logo, "Mafold" and the
// unread count on the left, Windows' own three buttons on the right.
//
// The document runs no script: the buttons are links the shell answers
// (shellLightsPlan.ts), and what changes — the count, square or round, the
// maximize button's picture — is one style sheet put in anew.

import { LIGHT_ORIGIN, type LightLabels } from "./shellLightsPlan";

/** `height`: what shows above the page — half the web's `--pill-top-h` (44).
 *  `tall`: the strip itself, its rest behind the page, past the page's corner. */
export const WINDOWS_BAR = { height: 22, side: 3, corner: 32, tall: 66 } as const;

/** The page's title is "(3) Mafold", "(99+) Mafold" or "Mafold". */
export const unreadIn = (title: string): string => /^\((\d{1,4}\+?)\) /.exec(title)?.[1] ?? "";

export interface BarState {
  unread: string;
  /** Maximized, snapped or full screen: square, from edge to edge. */
  flat: boolean;
  /** The middle button puts the window back. */
  zoomed: boolean;
}

export const barCss = (s: BarState): string =>
  `:root{--unread:"${s.unread ? `(${s.unread.replace(/[^\d+]/g, "")})` : ""}"!important` +
  `${s.flat ? ";--corner:0px!important;--left:14px!important;--right:4px!important" : ""}` +
  `${s.zoomed ? ";--max:none!important;--back:block!important" : ""}}`;

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const glyph = (cls: string, d: string) => `<svg class="${cls}" viewBox="0 0 10 10"><path d="${d}"/></svg>`;

/** `logo`: the brand's, as a data: address; black, turned over in the dark. */
export const barDocument = (labels: LightLabels, logo: string): string => {
  const { height, corner, side } = WINDOWS_BAR;
  const button = (action: string, label: string, inside: string) => `<a href="${LIGHT_ORIGIN}${action}" class="${action}" title="${attr(label)}" aria-label="${attr(label)}">${inside}</a>`;
  return (
    "data:text/html;charset=utf-8," +
    encodeURIComponent(
      `<!doctype html><html><head><meta charset="utf-8">` +
        `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">` +
        `<style>` +
        `:root{color-scheme:light dark;--corner:${corner}px;--left:${Math.round(corner * 0.65)}px;--right:12px;--max:block;--back:none;--unread:"";` +
        `--glass:rgb(255 255 255/.85);--edge:rgb(255 255 255/.55);--rim:rgb(255 255 255/.22);--text:#1a1a1a;--over:rgb(26 26 26/.09)}` +
        `@media (prefers-color-scheme:dark){:root{--glass:rgb(36 36 38/.85);--edge:rgb(255 255 255/.14);--rim:rgb(255 255 255/.06);--text:#f0f0f0;--over:rgb(240 240 240/.09)}img{filter:invert(1)}}` +
        `*{box-sizing:border-box}html,body{margin:0;height:100%;overflow:hidden;background:transparent;cursor:default;-webkit-user-select:none;user-select:none}` +
        `main{position:relative;height:100%;overflow:hidden;border-radius:var(--corner) var(--corner) 0 0;background:var(--glass);box-shadow:inset 0 .5px var(--edge),inset 0 0 0 .5px var(--rim);color:var(--text);font:600 12px/${height}px "Segoe UI",system-ui,sans-serif}` +
        // What shows, and no more, drags: Windows asks every page in the window
        // whether a point does, the ones behind the app's page too.
        `header{height:${height}px;padding-left:var(--left);display:flex;align-items:center;gap:6px;white-space:nowrap;-webkit-app-region:drag}` +
        `img{width:17px;height:17px;-webkit-user-drag:none}i{font-style:normal;font-weight:500;opacity:.72;font-variant-numeric:tabular-nums}i::after{content:var(--unread)}` +
        `nav{position:absolute;top:0;right:0;display:flex}` +
        `a{width:40px;height:${WINDOWS_BAR.tall}px;padding-top:6px;display:flex;justify-content:center;color:inherit;cursor:default;outline-offset:-3px;-webkit-user-drag:none;-webkit-app-region:no-drag}` +
        `a:hover{background:var(--over)}a.close{width:calc(40px + var(--right));padding-right:var(--right)}a.close:hover{background:#c42b1c;color:#fff}` +
        `svg{width:10px;height:10px;fill:none;stroke:currentColor;stroke-width:1}.max{display:var(--max)}.back{display:var(--back)}` +
        `@media (max-width:${560 - 2 * side}px){a{width:28px}a.close{width:calc(28px + var(--right))}}` +
        // Windows' transparency effects are off (its settings, saving battery):
        // nothing is blurred behind it then.
        `@media (prefers-reduced-transparency:reduce){:root{--glass:#fff}}@media (prefers-reduced-transparency:reduce) and (prefers-color-scheme:dark){:root{--glass:#242426}}` +
        // High contrast takes the colours: Windows' own there, nothing see-through.
        `@media (forced-colors:active){main{background:Canvas}img{filter:none}}` +
        `</style></head><body><main><header><img src="${attr(logo)}" alt="">Mafold <i></i></header><nav>` +
        button("minimize", labels.minimize, glyph("", "M0 5.5h10")) +
        button("zoom", labels.zoom, glyph("max", "M2 .5h6a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-6a1.5 1.5 0 0 1-1.5-1.5v-6a1.5 1.5 0 0 1 1.5-1.5z") + glyph("back", "M2 2.5h4a1.5 1.5 0 0 1 1.5 1.5v4a1.5 1.5 0 0 1-1.5 1.5h-4a1.5 1.5 0 0 1-1.5-1.5v-4a1.5 1.5 0 0 1 1.5-1.5zM2.8.5h4.2a2.5 2.5 0 0 1 2.5 2.5v4.2")) +
        button("close", labels.close, glyph("", "m.5.5 9 9m0-9-9 9")) +
        `</nav></main></body></html>`,
    )
  );
};
