// Windows' three buttons where the shell draws them (src/main/windowsBarPlan.ts).

import { describe, expect, it } from "vitest";

import { lightAction, slotNoDrag } from "../src/main/shellLightsPlan";
import { barCss, barDocument, DESK_BAR_HEIGHT, WINDOWS_BAR } from "../src/main/windowsBarPlan";

const labels = { close: "Close Window", minimize: "Minimize", zoom: 'Max "&" <b>' };
const html = decodeURIComponent(barDocument(labels));

describe("Windows' three buttons", () => {
  it("stand where the page's do (mafold-web WindowCaption.tsx, `.mf-caption`)", () => {
    expect(WINDOWS_BAR).toEqual({ height: 28, button: 46, right: 11 });
    expect(html).toContain("a{width:46px;height:28px");
    expect(decodeURIComponent(barDocument(labels, DESK_BAR_HEIGHT))).toContain("a{width:46px;height:44px");
  });
  it("minimize, maximize and close, in Windows' order, each a link the shell reads back", () => {
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs.map(lightAction)).toEqual(["minimize", "zoom", "close"]);
  });
  it("carries no script, reaches nothing outside and escapes its labels", () => {
    expect(html).toContain("default-src 'none'");
    expect(html).not.toContain("<script");
    expect(html).toContain("Max &quot;&amp;&quot; &lt;b>");
  });
  it("reach the corner while the window is flat; the middle one offers the way back only where it is one", () => {
    expect(barCss({ flat: false, zoomed: false })).toBe(":root{--at:11px!important;--max:block!important;--back:none!important}");
    expect(barCss({ flat: true, zoomed: false })).toContain("--at:0px!important;--max:block");
    expect(barCss({ flat: true, zoomed: true })).toContain("--at:0px!important;--max:none!important;--back:block");
  });
  it("their place comes out of a page's drag region from the right, whatever the page's zoom", () => {
    const box = { right: 0, top: 0, width: 149, height: 28 };
    expect(slotNoDrag(box)).toContain("right:0px!important;top:0px!important;width:149px!important;height:28px!important");
    expect(slotNoDrag(box, 2)).toContain("width:74.5px!important;height:14px!important");
  });
});
