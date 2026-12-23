import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { readSavedAppearance, saveAppearance } from "../src/main/appearance";
import { cutFor, readCornerShadow, readSavedCorners, readWindowCorners, saveWindowCorners, shapeSafe, windowCut } from "../src/main/windowCorners";
import { resolveConfig, PRODUCTION } from "../src/main/config";
import { Strings } from "../src/main/i18n";
import { clip, RateLimit, RecentActs, uniqueName } from "../src/main/limits";
import { badgePng, badgeSize, badgeText, encodePng, renderBadge } from "../src/main/png";
import { SiteGrants } from "../src/main/siteGrants";
import { fit, MAC_MIN_SIZE, MIN_SIZE, minSizeFor } from "../src/main/windowState";
import { nextZoom, readSavedZoom, saveZoom } from "../src/main/zoom";
import { arrangedBounds, capsFor, framePlan, LIGHT, mainCapsFor, NATIVE_TRAFFIC_POSITION, TITLE_BAR, TRAFFIC_PILL } from "../src/main/chrome";
import { notifySettingsUrl, parsePermission } from "../src/main/notifyPermission";
import { APP_ID } from "../src/main/config";
import { WINDOW_CORNER } from "../src/shared/desktopHost.generated";
import { readCornerRadius } from "../src/main/validate";

describe("notification permission", () => {
  it("reads back only what it wrote; anything else is unknown", () => {
    expect(parsePermission(JSON.stringify({ permission: "blocked" }))).toBe("blocked");
    expect(parsePermission(JSON.stringify({ permission: "allowed" }))).toBe("allowed");
    expect(parsePermission(JSON.stringify({ permission: "granted" }))).toBe("unknown");
    expect(parsePermission("null")).toBe("unknown");
    expect(parsePermission("{not json")).toBe("unknown");
    expect(parsePermission(null)).toBe("unknown");
  });
  it("opens Mafold's own page of the system's notification settings", () => {
    expect(notifySettingsUrl("macos", "26.2", APP_ID)).toBe(
      "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=com.mafold.desktop",
    );
    expect(notifySettingsUrl("macos", "13.0", APP_ID)).toContain("com.apple.Notifications-Settings.extension");
    // Monterey still has System Preferences and its pane id.
    expect(notifySettingsUrl("macos", "12.7.6", APP_ID)).toBe("x-apple.systempreferences:com.apple.preference.notifications?id=com.mafold.desktop");
    expect(notifySettingsUrl("windows", "10.0.26100", APP_ID)).toBe("ms-settings:notifications");
    expect(notifySettingsUrl("linux", "6.8", APP_ID)).toBeNull();
  });
  it("is offered on every OS the shell ships for", () => {
    expect(capsFor("macos")).toContain("notify-settings");
    expect(capsFor("windows")).toContain("notify-settings");
  });
});

describe("resolveConfig", () => {
  it("takes an update feed only from e2e: a packaged app has the CDN's, npm start none", () => {
    const env = { MAFOLD_DESKTOP_TEST_UPDATE_FEED: "http://127.0.0.1:1/", MAFOLD_DESKTOP_USER_DATA: "/tmp/x" };
    expect(resolveConfig(env, false).updateFeed).toBe("http://127.0.0.1:1/");
    expect(resolveConfig(env, true).updateFeed).toBe(PRODUCTION.updateFeed);
    expect(resolveConfig({ MAFOLD_DESKTOP_TEST_UPDATE_FEED: "http://127.0.0.1:1/" }, false).updateFeed).toBeNull();
  });
  it("ignores the environment entirely when packaged", () => {
    const c = resolveConfig({ MAFOLD_DESKTOP_WEB: "http://evil.test", MAFOLD_DESKTOP_USER_DATA: "/tmp/x" }, true);
    expect(c).toEqual({ ...PRODUCTION, test: null });
  });
  it("takes a local web and api when unpackaged, and never updates", () => {
    const c = resolveConfig({ MAFOLD_DESKTOP_WEB: "http://127.0.0.1:5000/whatever", MAFOLD_DESKTOP_API: "http://127.0.0.1:5001" }, false);
    expect(c.webOrigin).toBe("http://127.0.0.1:5000");
    expect(c.startUrl).toBe("http://127.0.0.1:5000/app");
    expect(c.apiOrigin).toBe("http://127.0.0.1:5001");
    expect(c.updateFeed).toBeNull();
  });
  it("refuses a non-web origin", () => {
    expect(() => resolveConfig({ MAFOLD_DESKTOP_WEB: "file:///x" }, false)).toThrow();
  });
});

describe("Strings", () => {
  const table = {
    en: { "desktop.a": "Hello {name}", "desktop.b": "B" },
    "zh-Hans": { "desktop.a": "你好 {name}", "desktop.b": "乙" },
  };
  it("picks the pack from the OS locale", () => {
    expect(new Strings(table, "zh-CN").language).toBe("zh-Hans");
    expect(new Strings(table, "zh-TW").language).toBe("zh-Hans");
    expect(new Strings(table, "en-GB").language).toBe("en");
    expect(new Strings(table, "fr-FR").language).toBe("en");
  });
  it("fills variables", () => {
    expect(new Strings(table, "en").t("desktop.a", { name: "Ada" })).toBe("Hello Ada");
  });
  it("follows the page for t(), never for frozen()", () => {
    const s = new Strings(table, "en");
    s.setLocale("zh-Hans", { "desktop.b": "page wording", "desktop.unknown": "x", "desktop.a": 5 });
    expect(s.t("desktop.b")).toBe("page wording");
    expect(s.frozen("desktop.b")).toBe("乙");
    expect(s.t("desktop.a", { name: "A" })).toBe("你好 A");
    expect(s.t("desktop.unknown")).toBe("desktop.unknown");
  });
});

describe("limits", () => {
  it("rate-limits per key", () => {
    const r = new RateLimit(1000);
    expect(r.allow("a", 0)).toBe(true);
    expect(r.allow("a", 500)).toBe(false);
    expect(r.allow("b", 500)).toBe(true);
    expect(r.allow("a", 1000)).toBe(true);
  });
  it("finds a free file name and strips path tricks", () => {
    const taken = new Set(["a.pdf", "a (1).pdf", "noext"]);
    expect(uniqueName("a.pdf", (n) => taken.has(n))).toBe("a (2).pdf");
    expect(uniqueName("noext", (n) => taken.has(n))).toBe("noext (1)");
    expect(uniqueName("../../etc/passwd", () => false)).toBe("__.._etc_passwd");
    expect(uniqueName("..\\..\\x.exe", () => false)).toBe("__.._x.exe");
    expect(uniqueName("", () => false)).toBe("download");
  });
  it("clips", () => {
    expect(clip("abcdef", 3)).toBe("abc");
    expect(clip(42, 3)).toBe("");
  });
});

describe("badge png", () => {
  it("says the count, then 9+", () => {
    expect([0, -1, NaN, 1, 9, 10, 500].map(badgeText)).toEqual(["", "", "", "1", "9", "9+", "9+"]);
    expect(badgePng(0)).toBeNull();
  });
  it("encodes a valid PNG of the right size", () => {
    const png = badgePng(3, 32)!;
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(png.readUInt32BE(16)).toBe(32); // IHDR width
    expect(png.readUInt32BE(20)).toBe(32); // IHDR height
    // IDAT round-trips to one filter byte + 32 RGBA pixels per row.
    const idatLen = png.readUInt32BE(33);
    const raw = inflateSync(png.subarray(41, 41 + idatLen));
    expect(raw.length).toBe(32 * (32 * 4 + 1));
  });
  it("draws white ink in the middle and leaves the corners clear", () => {
    const px = renderBadge("8", 32);
    const at = (x: number, y: number) => px.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 4);
    expect(at(0, 0)[3]).toBe(0);
    expect([...at(16, 16)].slice(0, 3)).toEqual([255, 255, 255]);
  });
  it("is drawn at the taskbar's own size for the screen's scale", () => {
    expect([1, 1.25, 1.5, 1.75, 2, 3, NaN, 0].map(badgeSize)).toEqual([16, 20, 24, 28, 32, 48, 16, 16]);
  });
  // linsky 12-17: the old badge filled the whole slot and "9+" smeared once
  // Windows shrank the one 32 px picture to 20/24 px.
  it("stays inside the slot with room around it, every digit whole", () => {
    for (const size of [16, 20, 24, 28, 32, 40, 48]) {
      for (const text of ["1", "8", "9+"]) {
        const px = renderBadge(text, size);
        const a = (x: number, y: number) => px[(y * size + x) * 4 + 3];
        const ink = (x: number, y: number) => px[(y * size + x) * 4] === 255 && px[(y * size + x) * 4 + 1] === 255;
        let top = size, bottom = -1, left = size, right = -1, dots = 0;
        for (let y = 0; y < size; y++) {
          for (let x = 0; x < size; x++) {
            if (a(x, y) === 0) continue;
            top = Math.min(top, y); bottom = Math.max(bottom, y);
            left = Math.min(left, x); right = Math.max(right, x);
            if (!ink(x, y)) continue;
            dots++;
            // Each white dot sits on red, never on the ring or past the edge.
            for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) expect(a(x + dx, y + dy)).toBe(255);
          }
        }
        expect(dots).toBeGreaterThan(0);
        expect(left).toBeGreaterThan(0);
        expect(right).toBeLessThan(size - 1);
        expect(bottom - top + 1).toBeLessThanOrEqual(Math.ceil(size * 0.75));
      }
    }
  });
  it("rejects a mismatched buffer", () => {
    expect(() => encodePng(2, 2, new Uint8Array(3))).toThrow();
  });
});

describe("window placement", () => {
  const screen = [{ x: 0, y: 0, width: 1440, height: 900 }];
  it("restores a window that is on screen", () => {
    expect(fit({ bounds: { x: 100, y: 100, width: 1000, height: 700 }, maximized: true }, screen)).toEqual({
      x: 100, y: 100, width: 1000, height: 700, maximized: true,
    });
  });
  it("drops a window left on an unplugged monitor", () => {
    expect(fit({ bounds: { x: 3000, y: 100, width: 1000, height: 700 }, maximized: false }, screen)).toBeNull();
  });
  it("never restores below the minimum size", () => {
    const r = fit({ bounds: { x: 10, y: 10, width: 100, height: 100 }, maximized: false }, screen)!;
    expect([r.width, r.height]).toEqual([MIN_SIZE.width, MIN_SIZE.height]);
  });
  it("goes down to a phone's width", () => {
    expect([MIN_SIZE.width, MIN_SIZE.height]).toEqual([390, 480]);
    expect(minSizeFor("windows")).toBe(MIN_SIZE);
    expect(minSizeFor("linux")).toBe(MIN_SIZE);
  });
  it("on macOS, opens no narrower than the web's desktop breakpoint — until a page says it knows the title bar", () => {
    // A window that has only ever been wide: the lights live in the chat list's head.
    expect(minSizeFor("macos")).toBe(MAC_MIN_SIZE);
    expect(minSizeFor("macos", { bounds: { x: 10, y: 10, width: 1240, height: 820 }, maximized: false })).toBe(MAC_MIN_SIZE);
    // One left narrower than that: only a page that knew the bar let it get there.
    const narrow = { bounds: { x: 10, y: 10, width: 390, height: 700 }, maximized: false };
    expect(minSizeFor("macos", narrow)).toBe(MIN_SIZE);
    const r = fit(narrow, screen, minSizeFor("macos", narrow))!;
    expect([r.width, r.height]).toEqual([390, 700]);
  });
});

describe("appearance kept across launches", () => {
  // A userData directory of its own for each.
  const userData = () => mkdtempSync(join(tmpdir(), "mafold-appearance-"));
  it("reads back what it saved — each of the three", () => {
    const dir = userData();
    for (const mode of ["dark", "light", "system"] as const) {
      saveAppearance(dir, mode);
      expect(readSavedAppearance(dir)).toBe(mode);
    }
  });
  it("follows the system when there is nothing saved, or nothing it can read", () => {
    expect(readSavedAppearance(userData())).toBe("system");
    for (const text of ["{not json", "null", "", JSON.stringify({ mode: "sepia" }), JSON.stringify({ mode: 1 })]) {
      const dir = userData();
      writeFileSync(join(dir, "appearance.json"), text);
      expect(readSavedAppearance(dir)).toBe("system");
    }
  });
  it("saving where it can't write fails nothing", () => {
    expect(() => saveAppearance(join(userData(), "no-such-dir"), "dark")).not.toThrow();
  });
});

describe("the window's corners kept across launches", () => {
  const userData = () => mkdtempSync(join(tmpdir(), "mafold-corners-"));
  const saved = (on: boolean, shadow: boolean) => {
    const dir = userData();
    saveWindowCorners(dir, { on, shadow });
    return dir;
  };
  const trial = (dir: string, version: string, pid: number) =>
    writeFileSync(join(dir, "window-corners-trial.json"), JSON.stringify({ version, pid }));
  it("reads back what it saved", () => {
    const dir = userData();
    for (const on of [true, false]) {
      for (const shadow of [true, false]) {
        saveWindowCorners(dir, { on, shadow });
        expect(readSavedCorners(dir)).toEqual({ on, shadow });
        expect(readWindowCorners(dir)).toBe(on);
      }
    }
  });
  it("is the system's window when there is nothing saved, or nothing it can read", () => {
    expect(readSavedCorners(userData())).toEqual({ on: false, shadow: false });
    for (const text of ["{not json", "null", "", JSON.stringify({ on: "true" }), JSON.stringify({ on: 1 })]) {
      const dir = userData();
      writeFileSync(join(dir, "window-corners.json"), text);
      expect(readWindowCorners(dir)).toBe(false);
    }
  });
  it("a file from before the shadow flag only cuts", () => {
    const dir = userData();
    writeFileSync(join(dir, "window-corners.json"), JSON.stringify({ on: true }));
    expect(readSavedCorners(dir)).toEqual({ on: true, shadow: false });
    expect(readCornerShadow(dir, "26.2.0", "0.1.31")).toBe(false);
  });
  it("saving where it can't write fails nothing", () => {
    expect(() => saveWindowCorners(join(userData(), "no-such-dir"), { on: true, shadow: true })).not.toThrow();
  });
  it("tells macOS the corner with the shadow flag, on macOS 26.2 and on", () => {
    expect(readCornerShadow(saved(true, true), "26.2.0", "0.1.31")).toBe(true);
    expect(readCornerShadow(saved(true, false), "26.2.0", "0.1.31")).toBe(false);
    expect(readCornerShadow(saved(true, true), "26.1.0", "0.1.31")).toBe(false);
    expect([["15.7.2"], ["26.0.0"], ["26.1"], ["26.2"], ["26.2.0"], ["26.3.1"], ["27.0"], [""]].map(([v]) => shapeSafe(v)))
      .toEqual([false, false, false, true, true, true, true, false]);
  });
  it("only cuts after a launch of this version died shaping its window, and tries again in the next version", () => {
    const dir = saved(true, true);
    trial(dir, "0.1.31", process.pid + 1);
    expect(readCornerShadow(dir, "26.2.0", "0.1.31")).toBe(false);
    expect(readCornerShadow(dir, "26.2.0", "0.1.32")).toBe(true);
  });
  it("is not put off by this launch's own trial", () => {
    const dir = saved(true, true);
    trial(dir, "0.1.31", process.pid);
    expect(readCornerShadow(dir, "26.2.0", "0.1.31")).toBe(true);
  });
  it("a cut that won't load is no cut, so the window is an ordinary one", () => {
    expect(windowCut(saved(true, false), "26.2.0", "0.1.31")).toBeNull();
    expect(windowCut(saved(true, true), "26.2.0", "0.1.31")).toBeNull();
    // Windows' cut takes no flag, and is an ordinary window without its module; Linux has none.
    expect(cutFor("windows", saved(false, false), "0.1.31")).toBeNull();
    expect(cutFor("linux", saved(true, true), "0.1.31")).toBeNull();
  });
});

describe("page zoom, Chrome's way", () => {
  const walk = (from: number, step: "in" | "out", n: number) => {
    const seen: number[] = [];
    for (let f = from, i = 0; i < n; i++) seen.push((f = nextZoom(f, step)));
    return seen.map((f) => Math.round(f * 100));
  };
  it("steps through Chrome's sizes, not by a fixed amount", () => {
    expect(walk(1, "in", 9)).toEqual([110, 125, 150, 175, 200, 250, 300, 400, 500]);
    expect(walk(1, "out", 7)).toEqual([90, 80, 75, 67, 50, 33, 25]);
  });
  it("stops at the ends of the ladder", () => {
    expect(nextZoom(5, "in")).toBe(5);
    expect(nextZoom(0.25, "out")).toBe(0.25);
  });
  it("from a size between two, goes to the nearer one that way", () => {
    // 1.2^0.5 — where the old half-level steps left people.
    expect(nextZoom(1.0954, "in")).toBe(1.1);
    expect(nextZoom(1.0954, "out")).toBe(1);
    expect(nextZoom(1.0999, "in")).toBe(1.25); // the same as 110%
  });
  it("reset, or a size that makes no sense, is 100%", () => {
    expect(nextZoom(2.5, "reset")).toBe(1);
    expect(nextZoom(Number.NaN, "in")).toBe(1);
    expect(nextZoom(0, "out")).toBe(1);
  });
  it("the size is kept across launches; anything unreadable is 100%", () => {
    const dir = mkdtempSync(join(tmpdir(), "mafold-zoom-"));
    expect(readSavedZoom(dir)).toBe(1);
    saveZoom(dir, 1.25);
    expect(readSavedZoom(dir)).toBe(1.25);
    for (const text of ["{not json", "null", JSON.stringify({ factor: "1.5" }), JSON.stringify({ factor: 9 }), JSON.stringify({ factor: 0.1 })]) {
      writeFileSync(join(dir, "zoom.json"), text);
      expect(readSavedZoom(dir)).toBe(1);
    }
    expect(() => saveZoom(join(dir, "no-such-dir"), 2)).not.toThrow();
  });
});

describe("window chrome (macOS)", () => {
  it("offers drawing the lights, and the bar they go in, on macOS and Windows (ops 12-21)", () => {
    for (const cap of ["window-controls", "window-titlebar"] as const) {
      expect(capsFor("macos")).toContain(cap);
      expect(capsFor("windows")).toContain(cap);
      expect(capsFor("linux")).not.toContain(cap);
    }
    // …but not to Windows' main window: its title bar is the shell's (ops 12-23).
    expect(capsFor("windows").filter((c) => !mainCapsFor("windows").includes(c)).sort()).toEqual(["window-controls", "window-titlebar"]);
    expect(mainCapsFor("macos")).toEqual(capsFor("macos"));
    expect(mainCapsFor("linux")).toEqual(capsFor("linux"));
    expect(capsFor("windows")).toContain("daemon");
    // On Windows the green light only maximizes and restores.
    for (const cap of ["window-arrange", "window-corners"] as const) {
      expect(capsFor("macos")).toContain(cap);
      expect(capsFor("windows")).not.toContain(cap);
      expect(capsFor("linux")).not.toContain(cap);
    }
  });
  it("in the phone layout: the shell's title bar, the page below it, the system's lights in it", () => {
    const size = { width: 390, height: 700 };
    expect(framePlan({ layout: "phone", fullscreen: false }, size)).toEqual({
      bar: true,
      page: { x: 0, y: TITLE_BAR.height, width: 390, height: 700 - TITLE_BAR.height },
      lights: TITLE_BAR.lights,
      corner: 0,
    });
    // As tall as the system's (31 + its line), the lights centred in it.
    expect(TITLE_BAR.height).toBe(32);
    expect(TITLE_BAR.lights.y + 8).toBe(TITLE_BAR.height / 2);
  });
  it("in the wide layout and in full screen: no bar, the page to the top edge", () => {
    for (const at of [
      { layout: "wide", fullscreen: false },
      { layout: "wide", fullscreen: true },
      { layout: "phone", fullscreen: true },
    ] as const) {
      const p = framePlan(at, { width: 1440, height: 900 });
      expect(p.bar).toBe(false);
      expect(p.page).toEqual({ x: 0, y: 0, width: 1440, height: 900 });
      // Where the page's pill draws them (it hides the system's while it does).
      expect(p.lights).toEqual(NATIVE_TRAFFIC_POSITION);
    }
    // Never a negative page, however short the window gets on the way.
    expect(framePlan({ layout: "phone", fullscreen: false }, { width: 390, height: 10 }).page.height).toBe(0);
  });
  it("draws the window's own corners only beside the chat list: wide, out of full screen, with the flag", () => {
    const size = { width: 1440, height: 900 };
    expect(framePlan({ layout: "wide", fullscreen: false, corners: true }, size).corner).toBe(WINDOW_CORNER);
    for (const at of [
      { layout: "wide", fullscreen: false },
      { layout: "wide", fullscreen: false, corners: false },
      { layout: "wide", fullscreen: true, corners: true },
      { layout: "phone", fullscreen: false, corners: true },
      { layout: "phone", fullscreen: true, corners: true },
    ] as const) {
      expect(framePlan(at, size).corner, JSON.stringify(at)).toBe(0);
    }
  });
  it("on Windows the page sits below the title bar in every layout, full screen too, and is as round in each (ops 12-23)", () => {
    const size = { width: 1440, height: 900 };
    for (const layout of ["phone", "wide"] as const) {
      expect(framePlan({ layout, fullscreen: false, corners: true, head: 22 }, size)).toMatchObject({ bar: false, page: { x: 0, y: 22, width: 1440, height: 878 }, corner: WINDOW_CORNER });
      expect(framePlan({ layout, fullscreen: true, corners: true, head: 22 }, size)).toMatchObject({ bar: false, page: { y: 22 }, corner: 0 });
      // A clip filling the screen has nothing over it.
      expect(framePlan({ layout, fullscreen: true, corners: true, head: 0 }, size)).toMatchObject({ bar: false, page: { x: 0, y: 0, width: 1440, height: 900 } });
    }
  });
  it("takes the corner the page asks for over the list's, only where it cuts one (the tabs' 10, ops 12-21)", () => {
    const size = { width: 1440, height: 900 };
    expect(framePlan({ layout: "wide", fullscreen: false, corners: true, asked: 10 }, size).corner).toBe(10);
    expect(framePlan({ layout: "wide", fullscreen: false, corners: true, asked: null }, size).corner).toBe(WINDOW_CORNER);
    expect(framePlan({ layout: "wide", fullscreen: false, corners: false, asked: 10 }, size).corner).toBe(0);
    expect(framePlan({ layout: "wide", fullscreen: true, corners: true, asked: 10 }, size).corner).toBe(0);
    expect([10, 0, WINDOW_CORNER, 10.5, -1, WINDOW_CORNER + 1, "10", null].map(readCornerRadius)).toEqual([10, 0, WINDOW_CORNER, null, null, null, null, null]);
  });

  it("takes corners of their own: the list's on the left, the page's 10 on the right (ops 12-21 «only window的右上角»)", () => {
    const size = { width: 1440, height: 900 };
    const tabs = { tl: WINDOW_CORNER, tr: 10, br: 10, bl: WINDOW_CORNER };
    expect(framePlan({ layout: "wide", fullscreen: false, corners: true, asked: tabs }, size).corner).toEqual(tabs);
    expect(framePlan({ layout: "wide", fullscreen: true, corners: true, asked: tabs }, size).corner).toBe(0);
    expect(framePlan({ layout: "phone", fullscreen: false, corners: true, asked: tabs }, size).corner).toBe(0);
    expect(readCornerRadius(tabs)).toEqual(tabs);
    // Four the same are one; a corner out of range, missing or not whole is the list's.
    expect(readCornerRadius({ tl: 10, tr: 10, br: 10, bl: 10 })).toBe(10);
    expect([{ ...tabs, tl: WINDOW_CORNER + 1 }, { ...tabs, br: 9.5 }, { tl: 10, tr: 10, br: 10 }, [10, 10, 10, 10], { ...tabs, bl: "30" }].map(readCornerRadius)).toEqual([null, null, null, null, null]);
  });
  it("arranges the window inside the display's work area", () => {
    const area = { x: 0, y: 25, width: 1513, height: 957 };
    const cur = { x: 300, y: 200, width: 1100, height: 700 };
    expect(arrangedBounds("fill", area, cur)).toEqual(area);
    const left = arrangedBounds("tile-left", area, cur);
    const right = arrangedBounds("tile-right", area, cur);
    expect(left).toEqual({ x: 0, y: 25, width: 756, height: 957 });
    // the odd pixel goes right, and the halves meet with no gap or overlap
    expect(right).toEqual({ x: 756, y: 25, width: 757, height: 957 });
    expect(left.x + left.width).toBe(right.x);
    expect(arrangedBounds("center", area, cur)).toEqual({ x: 207, y: 154, width: 1100, height: 700 });
    // a window bigger than the area is clamped to it
    expect(arrangedBounds("center", area, { x: 0, y: 0, width: 4000, height: 3000 })).toEqual(area);
    // a second display to the left (negative x) keeps its own origin
    expect(arrangedBounds("tile-right", { x: -1920, y: 0, width: 1920, height: 1055 }, cur)).toEqual({ x: -960, y: 0, width: 960, height: 1055 });
  });
  it("puts the system's lights inside mafold-mac's pill slot", () => {
    // the three buttons span ~54×16 from this corner
    expect(NATIVE_TRAFFIC_POSITION.x).toBeGreaterThanOrEqual(TRAFFIC_PILL.left);
    expect(NATIVE_TRAFFIC_POSITION.x + 3 * LIGHT.size + 2 * LIGHT.gap).toBeLessThanOrEqual(TRAFFIC_PILL.left + TRAFFIC_PILL.width);
    expect(NATIVE_TRAFFIC_POSITION.y + 8).toBe(TRAFFIC_PILL.top + TRAFFIC_PILL.height / 2);
  });
});

describe("SiteGrants", () => {
  const dir = mkdtempSync(join(tmpdir(), "site-grants-"));
  const file = join(dir, "nested", "grants.json");

  it("remembers a site's answer across restarts, per site and per thing", () => {
    const a = new SiteGrants(file);
    expect(a.get("https://a.example", "camera")).toBeUndefined();
    a.set("https://a.example", "camera", true);
    a.set("https://a.example", "location", false);
    a.set("https://b.example", "camera", false);
    const b = new SiteGrants(file);
    expect(b.get("https://a.example", "camera")).toBe(true);
    expect(b.get("https://a.example", "location")).toBe(false);
    expect(b.get("https://b.example", "camera")).toBe(false);
    expect(b.get("https://b.example", "location")).toBeUndefined();
  });

  it("forgets everything when told to", () => {
    const a = new SiteGrants(file);
    a.clear();
    expect(a.get("https://a.example", "camera")).toBeUndefined();
    expect(new SiteGrants(file).get("https://a.example", "camera")).toBeUndefined();
  });

  it("reads a broken file as nothing said, and a site named like a prototype as a site", () => {
    writeFileSync(file, "{ not json");
    const a = new SiteGrants(file);
    expect(a.get("__proto__", "polluted")).toBeUndefined();
    writeFileSync(file, JSON.stringify({ "https://a.example": { camera: "yes", location: true } }));
    const b = new SiteGrants(file);
    expect(b.get("https://a.example", "camera")).toBeUndefined();
    expect(b.get("https://a.example", "location")).toBe(true);
  });
});

describe("RecentActs", () => {
  it("counts a touch for its window, and only for who was touched", () => {
    const acts = new RecentActs<object>(5000);
    const site = {};
    expect(acts.recent(site, 1000)).toBe(false);
    acts.saw(site, 1000);
    expect(acts.recent(site, 5999)).toBe(true);
    expect(acts.recent(site, 6000)).toBe(false);
    expect(acts.recent({}, 1000)).toBe(false);
  });
});
