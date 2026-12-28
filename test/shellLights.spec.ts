// What the shell's own window buttons on Windows say (src/main/shellLightsPlan.ts).

import { describe, expect, it } from "vitest";

import { coverPage } from "../src/main/coverPlan";
import { lightAction, slotNoDrag } from "../src/main/shellLightsPlan";
import { APP_GROUND } from "../src/shared/appGround.generated";

describe("the shell's own window buttons", () => {
  it("each is a link the shell reads back as what it does, and nothing else is", () => {
    for (const a of ["close", "minimize", "zoom"]) expect(lightAction(`https://window-lights.invalid/${a}`)).toBe(a);
    for (const url of ["https://window-lights.invalid/", "https://window-lights.invalid/fullscreen", "https://window-lights.invalid/close?x", "https://example.com/close", "about:blank"])
      expect(lightAction(url), url).toBeNull();
  });
  it("takes a corner out of a page's drag region, whatever the page's zoom", () => {
    const p = { top: 10, left: 12, width: 72, height: 44 };
    expect(slotNoDrag(p)).toContain("left:12px!important;top:10px!important;width:72px!important;height:44px!important");
    expect(slotNoDrag(p, 2)).toContain("left:6px!important;top:5px!important;width:36px!important");
    expect(coverPage(APP_GROUND, slotNoDrag(p))).toContain("no-drag");
    expect(coverPage(APP_GROUND)).not.toContain("html::after");
  });
});
