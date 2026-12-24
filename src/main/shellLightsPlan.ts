// What the shell's own window buttons on Windows (shellLights.ts,
// windowsBarPlan.ts) say when pressed, and their place in a page. No Electron
// here (tested in test/shellLights.spec.ts).
//
// The documents they sit in run no script, so each is a link to an address
// nothing answers at; the shell hears the navigation, stops it, and does what
// the link says.

import type { WindowAction } from "../shared/desktopHost.generated";

/** `.invalid` (RFC 2606) never resolves; the navigation is stopped anyway. */
export const LIGHT_ORIGIN = "https://window-lights.invalid/";

type Light = Extract<WindowAction, "close" | "minimize" | "zoom">;
const LIGHTS: readonly Light[] = ["close", "minimize", "zoom"];

/** What a navigation in such a document asks of the window; null: nothing. */
export function lightAction(url: string): Light | null {
  if (!url.startsWith(LIGHT_ORIGIN)) return null;
  const a = url.slice(LIGHT_ORIGIN.length);
  return LIGHTS.find((l) => l === a) ?? null;
}

export type LightLabels = Record<Light, string>;

/** Takes a box at one of the window's upper corners out of a document's own
 *  drag region. Windows asks every page
 *  in the window whether a point drags it and the first yes wins, so a page
 *  that drags all over — the loading picture, the offline page — would take the
 *  press meant for the buttons over it. `html::after` comes last in the
 *  document, and there the last box wins. `zoom`: the page's, the box is DIP. */
export function slotNoDrag(p: { top: number; width: number; height: number } & ({ left: number } | { right: number }), zoom = 1): string {
  const px = (v: number) => `${Math.round((v / zoom) * 100) / 100}px`;
  return (
    `html::after{content:""!important;display:block!important;position:fixed!important;${"left" in p ? `left:${px(p.left)}` : `right:${px(p.right)}`}!important;top:${px(p.top)}!important;` +
    `width:${px(p.width)}!important;height:${px(p.height)}!important;pointer-events:none!important;background:none!important;-webkit-app-region:no-drag!important}`
  );
}
