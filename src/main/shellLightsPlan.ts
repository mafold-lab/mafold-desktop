// The lights the shell draws itself on Windows (shellLights.ts, frame.ts): the
// markup, the CSS, and what a press on one means. No Electron here (tested in
// test/shellLights.spec.ts).
//
// They look like the page's (mafold-web WindowLights.tsx, which copied
// mafold-mac's): 12px dots 6 apart, the same three colours, a glyph in each
// while the pointer is on any of them. The documents they sit in run no script,
// so each is a link to an address nothing answers at; the shell hears the
// navigation, stops it, and does what the link says.

import { LIGHT, TRAFFIC_PILL } from "./chrome";
import type { WindowAction } from "../shared/desktopHost.generated";

/** `.invalid` (RFC 2606) never resolves; the navigation is stopped anyway. */
export const LIGHT_ORIGIN = "https://window-lights.invalid/";

type Light = Extract<WindowAction, "close" | "minimize" | "zoom">;
const LIGHTS: readonly { action: Light; color: string; tone: string; d: string }[] = [
  { action: "close", color: "#ff5f57", tone: "rgba(77,0,0,.85)", d: "M3.6 3.6 8.4 8.4M8.4 3.6 3.6 8.4" },
  { action: "minimize", color: "#ffbd2e", tone: "rgba(153,87,0,.9)", d: "M3 6h6" },
  { action: "zoom", color: "#28c840", tone: "rgba(0,101,0,.85)", d: "M3 6h6M6 3v6" },
];

/** What a navigation in such a document asks of the window; null: nothing. */
export function lightAction(url: string): Light | null {
  if (!url.startsWith(LIGHT_ORIGIN)) return null;
  const a = url.slice(LIGHT_ORIGIN.length);
  return LIGHTS.find((l) => l.action === a)?.action ?? null;
}

export type LightLabels = Record<Light, string>;

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export const LIGHTS_CSS =
  `.lights{display:flex;align-items:center;gap:${LIGHT.gap}px;width:max-content}` +
  `.lights a{display:block;width:${LIGHT.size}px;height:${LIGHT.size}px;border-radius:50%;outline-offset:2px;cursor:pointer;-webkit-app-region:no-drag;-webkit-user-drag:none}` +
  `.lights svg{display:block;opacity:0}` +
  `.lights:hover svg,.lights:focus-within svg{opacity:1}`;

export const lightsHtml = (labels: LightLabels): string =>
  `<div class="lights">` +
  LIGHTS.map(
    (l) =>
      `<a href="${LIGHT_ORIGIN}${l.action}" title="${attr(labels[l.action])}" aria-label="${attr(labels[l.action])}" style="background:${l.color}">` +
      `<svg width="${LIGHT.size}" height="${LIGHT.size}" viewBox="0 0 12 12" fill="none"><path d="${l.d}" stroke="${l.tone}" stroke-width="1.3" stroke-linecap="round"/></svg></a>`,
  ).join("") +
  `</div>`;

/** The three on nothing, in the page's pill slot (chrome.ts TRAFFIC_PILL): the
 *  dots stand exactly where the page's will, the slot around them drags. */
export const slotDocument = (labels: LightLabels): string =>
  "data:text/html;charset=utf-8," +
  encodeURIComponent(
    `<!doctype html><html><head><meta charset="utf-8">` +
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">` +
      `<style>html,body{margin:0;height:100%;overflow:hidden;background:transparent;cursor:default;user-select:none}` +
      `body{display:grid;place-items:center;-webkit-app-region:drag}${LIGHTS_CSS}</style></head><body>${lightsHtml(labels)}</body></html>`,
  );

/** Takes the slot out of a document's own drag region. Windows asks every page
 *  in the window whether a point drags it and the first yes wins, so a page
 *  that drags all over — the loading picture, the offline page — would take the
 *  press meant for the lights over it. `html::after` comes last in the
 *  document, and there the last box wins. `zoom`: the page's, the slot is DIP. */
export const slotNoDragCss = (zoom = 1): string => slotNoDrag(TRAFFIC_PILL, zoom);

/** The same for any box at one of the window's upper corners. */
export function slotNoDrag(p: { top: number; width: number; height: number } & ({ left: number } | { right: number }), zoom = 1): string {
  const px = (v: number) => `${Math.round((v / zoom) * 100) / 100}px`;
  return (
    `html::after{content:""!important;display:block!important;position:fixed!important;${"left" in p ? `left:${px(p.left)}` : `right:${px(p.right)}`}!important;top:${px(p.top)}!important;` +
    `width:${px(p.width)}!important;height:${px(p.height)}!important;pointer-events:none!important;background:none!important;-webkit-app-region:no-drag!important}`
  );
}
