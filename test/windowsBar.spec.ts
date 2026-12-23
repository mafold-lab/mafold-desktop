// Windows' three buttons where the shell draws them (src/main/windowsBarPlan.ts).

import { describe, expect, it } from "vitest";

import { lightAction, slotNoDrag } from "../src/main/shellLightsPlan";
import { barCss, barDocument, WINDOWS_BAR } from "../src/main/windowsBarPlan";

const labels = { close: "Close Window", minimize: "Minimize", zoom: 'Max "&" <b>' };
const html = decodeURIComponent(barDocument(labels));

describe("Windows' three buttons", () => {
  it("stand where the page's do (mafold-web WindowCaption.tsx, `.mf-caption`)", () => {
    expect(WINDOWS_BAR).toEqual({ height: 12, button: 36, right: 16 });
    expect(html).toContain("a{width:36px;height:12px");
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
    expect(barCss({ flat: false, zoomed: false })).toBe(":root{--at:16px!important;--max:block!important;--back:none!important}");
    expect(barCss({ flat: true, zoomed: false })).toContain("--at:0px!important;--max:block");
    expect(barCss({ flat: true, zoomed: true })).toContain("--at:0px!important;--max:none!important;--back:block");
  });
  it("their place comes out of a page's drag region from the right, whatever the page's zoom", () => {
    const box = { right: 0, top: 0, width: 124, height: 12 };
    expect(slotNoDrag(box)).toContain("right:0px!important;top:0px!important;width:124px!important;height:12px!important");
    expect(slotNoDrag(box, 2)).toContain("width:62px!important;height:6px!important");
  });
});
