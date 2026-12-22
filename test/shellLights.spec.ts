// The lights the shell draws itself on Windows (src/main/shellLightsPlan.ts).

import { describe, expect, it } from "vitest";

import { TRAFFIC_PILL } from "../src/main/chrome";
import { coverPage } from "../src/main/coverPlan";
import { lightAction, lightsHtml, slotDocument, slotNoDragCss } from "../src/main/shellLightsPlan";
import { APP_GROUND } from "../src/shared/appGround.generated";

const labels = { close: "Close Window", minimize: "Minimize", zoom: 'Max "&" <b>' };

describe("the shell's own lights", () => {
  it("each is a link the shell reads back as what it does, and nothing else is", () => {
    const hrefs = [...lightsHtml(labels).matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs.map(lightAction)).toEqual(["close", "minimize", "zoom"]);
    for (const url of ["https://window-lights.invalid/", "https://window-lights.invalid/fullscreen", "https://window-lights.invalid/close?x", "https://example.com/close", "about:blank"])
      expect(lightAction(url), url).toBeNull();
  });
  it("carries no script and escapes its labels", () => {
    const html = decodeURIComponent(slotDocument(labels));
    expect(html).toContain("default-src 'none'");
    expect(html).not.toContain("<script");
    expect(html).toContain("Max &quot;&amp;&quot; &lt;b>");
  });
  it("takes the page's pill slot out of a page's drag region, whatever the page's zoom", () => {
    const p = TRAFFIC_PILL;
    expect(slotNoDragCss()).toContain(`left:${p.left}px!important;top:${p.top}px!important;width:${p.width}px!important;height:${p.height}px!important`);
    expect(slotNoDragCss(2)).toContain(`left:${p.left / 2}px!important;top:${p.top / 2}px!important;width:${p.width / 2}px!important`);
    expect(coverPage(APP_GROUND, slotNoDragCss())).toContain("no-drag");
    expect(coverPage(APP_GROUND)).not.toContain("html::after");
  });
});
