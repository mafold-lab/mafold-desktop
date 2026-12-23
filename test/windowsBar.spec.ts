// Windows' title bar (src/main/windowsBarPlan.ts).

import { describe, expect, it } from "vitest";

import { lightAction } from "../src/main/shellLightsPlan";
import { barCss, barDocument, unreadIn, WINDOWS_BAR } from "../src/main/windowsBarPlan";

const labels = { close: "Close Window", minimize: "Minimize", zoom: 'Max "&" <b>' };
const html = decodeURIComponent(barDocument(labels, "data:image/svg+xml;base64,AAAA"));

describe("Windows' title bar", () => {
  it("is what ops tuned: half a top pill high, 3 in, 32 round, 15% see-through (12-23)", () => {
    expect(WINDOWS_BAR).toMatchObject({ height: 22, side: 3, corner: 32 });
    expect(html).toContain("--glass:rgb(255 255 255/.85)");
  });
  it("has minimize, maximize and close, in Windows' order, each a link the shell reads back", () => {
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs.map(lightAction)).toEqual(["minimize", "zoom", "close"]);
  });
  it("carries no script, reaches nothing outside and escapes its labels", () => {
    expect(html).toContain("default-src 'none'");
    expect(html).not.toContain("<script");
    expect(html).toContain("Max &quot;&amp;&quot; &lt;b>");
  });
  it("reads the count off the page's title, and nothing from another title", () => {
    expect(["(3) Mafold", "(99+) Mafold", "Mafold", "(notes) Mafold", "", '(1"}) x'].map(unreadIn)).toEqual(["3", "99+", "", "", "", ""]);
    expect(barCss({ unread: "99+", flat: false, zoomed: false })).toContain('--unread:"(99+)"');
    expect(barCss({ unread: "", flat: false, zoomed: false })).toContain('--unread:""');
  });
  it("is square while the window is flat, and offers the way back while it is maximized", () => {
    expect(barCss({ unread: "", flat: false, zoomed: false })).not.toMatch(/--corner|--back/);
    expect(barCss({ unread: "", flat: true, zoomed: false })).toContain("--corner:0px");
    expect(barCss({ unread: "", flat: true, zoomed: true })).toContain("--back:block");
  });
});
