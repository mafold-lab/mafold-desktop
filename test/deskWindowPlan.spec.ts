import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { areaAt, DeskInbox, deskOpenKind, isKeptDesk, placeDesk, readDeskWindow, readOpenFeatures, writeDeskWindow } from "../src/main/deskWindowPlan";
import { readDeskDragAction, readDeskFrame, readDeskOpen, readEventName, readScreenPoint } from "../src/main/validate";
import { DESK_DRAG_FRAME, deskFrame, MAX_DESK_OPEN, MAX_DESKS } from "../src/shared/desktopHost.generated";

describe("DeskInbox", () => {
  it("hands over what waited, oldest first, once", () => {
    const inbox = new DeskInbox();
    inbox.add("a");
    inbox.add("b");
    expect(inbox.take()).toEqual(["a", "b"]);
    expect(inbox.take()).toEqual([]);
  });
  it("keeps only the latest when a page never listens", () => {
    const inbox = new DeskInbox();
    for (let i = 0; i < 40; i++) inbox.add(String(i));
    const held = inbox.take();
    expect(held).toHaveLength(32);
    expect(held[0]).toBe("8");
    expect(held.at(-1)).toBe("39");
  });
});

describe("desk-window.json", () => {
  it("reads back where it was", () => {
    const file = join(mkdtempSync(join(tmpdir(), "desk-")), "desk-window.json");
    expect(readDeskWindow(file)).toBeNull();
    writeDeskWindow(file, { x: 10, y: 20, width: 1100, height: 760 });
    expect(readDeskWindow(file)).toEqual({ x: 10, y: 20, width: 1100, height: 760 });
  });
  it("forgets what isn't a place", () => {
    const file = join(mkdtempSync(join(tmpdir(), "desk-")), "desk-window.json");
    writeFileSync(file, JSON.stringify({ bounds: { x: 1, y: "2", width: 3, height: 4 } }));
    expect(readDeskWindow(file)).toBeNull();
    writeFileSync(file, "not json");
    expect(readDeskWindow(file)).toBeNull();
  });
});

describe("readDeskOpen", () => {
  it("passes a link or a file on as it came", () => {
    const site = JSON.stringify({ kind: "site", url: "https://example.com", incognito: true });
    expect(readDeskOpen(site)).toBe(site);
    const file = JSON.stringify({ kind: "file", file: { id: "file:x", page: { name: "a.pdf", kind: "pdf" } } });
    expect(readDeskOpen(file)).toBe(file);
  });
  it("refuses anything else", () => {
    expect(readDeskOpen({ kind: "site", url: "https://example.com" })).toBeNull();
    expect(readDeskOpen("{")).toBeNull();
    expect(readDeskOpen(JSON.stringify({ kind: "app", appId: "x" }))).toBeNull();
    expect(readDeskOpen(JSON.stringify({ kind: "site", url: 3 }))).toBeNull();
    expect(readDeskOpen(JSON.stringify({ kind: "site", url: "x".repeat(9000) }))).toBeNull();
    expect(readDeskOpen(JSON.stringify({ kind: "file", file: [] }))).toBeNull();
    expect(readDeskOpen(JSON.stringify({ kind: "file", file: { a: "x".repeat(MAX_DESK_OPEN) } }))).toBeNull();
  });
  it("is an event the Desk's page may listen to", () => {
    expect(readEventName("desk-open")).toBe("desk-open");
  });
});

describe("desk-tabs: which window the main page opens", () => {
  it("the kept Desk, the others, and the drag layer, blank only", () => {
    expect(deskOpenKind("mafold-desk", "about:blank")).toEqual({ desk: "mafold-desk" });
    expect(deskOpenKind(deskFrame(1), "about:blank")).toEqual({ desk: "mafold-desk:1" });
    expect(deskOpenKind(deskFrame(MAX_DESKS - 1), "about:blank")).toEqual({ desk: `mafold-desk:${MAX_DESKS - 1}` });
    expect(deskOpenKind(DESK_DRAG_FRAME, "about:blank")).toBe("drag");
    expect(deskOpenKind(deskFrame(2), "https://example.com/")).toBe("refused");
    expect(deskOpenKind(DESK_DRAG_FRAME, "https://example.com/")).toBe("refused");
  });
  it("leaves every other name alone — more than MAX_DESKS, odd spellings, popups", () => {
    for (const name of [`mafold-desk:${MAX_DESKS}`, "mafold-desk:0", "mafold-desk:01", "mafold-desk:-1", "mafold-desk:1:2", "mafold-desk-dragx", "signin", "", "_blank"]) {
      expect(deskOpenKind(name, "about:blank")).toBeNull();
    }
    expect(isKeptDesk("mafold-desk")).toBe(true);
    expect(isKeptDesk(deskFrame(3))).toBe(false);
  });
});

describe("desk-tabs: where another Desk opens", () => {
  it("reads left / top / width / height from the features, nothing else", () => {
    expect(readOpenFeatures("left=120,top=80")).toEqual({ left: 120, top: 80 });
    expect(readOpenFeatures("left = 120.6, top=-40 width=900;height=700")).toEqual({ left: 121, top: -40, width: 900, height: 700 });
    expect(readOpenFeatures("popup,noopener,nodeIntegration=yes,width=0,height=-3,left=1e9,top=abc,xleft=5")).toEqual({});
    expect(readOpenFeatures("")).toEqual({});
  });
  const one = [{ x: 0, y: 25, width: 1440, height: 875 }];
  const two = [{ x: 0, y: 25, width: 1440, height: 875 }, { x: 1440, y: 0, width: 1920, height: 1040 }];
  const main = { x: 100, y: 100, width: 1240, height: 820 };
  it("opens where it was dropped, at the size asked or the kept one's", () => {
    expect(placeDesk({ left: 200, top: 100 }, { width: 1100, height: 760 }, one, main)).toEqual({ x: 200, y: 100, width: 1100, height: 760 });
    expect(placeDesk({ left: 200, top: 150, width: 600, height: 500 }, { width: 1100, height: 760 }, one, main)).toEqual({ x: 200, y: 150, width: 600, height: 500 });
  });
  it("is moved in to lie wholly on the display the point is on", () => {
    // Dropped near the bottom-right: moved up and left, not off the edge.
    expect(placeDesk({ left: 1300, top: 800 }, { width: 1100, height: 760 }, one, main)).toEqual({ x: 340, y: 140, width: 1100, height: 760 });
    // Above the menu bar: down onto the work area.
    expect(placeDesk({ left: 10, top: 0 }, { width: 800, height: 600 }, one, main)).toEqual({ x: 10, y: 25, width: 800, height: 600 });
    // On the second display, it stays there.
    expect(placeDesk({ left: 3000, top: 500 }, { width: 1100, height: 760 }, two, main)).toEqual({ x: 2260, y: 280, width: 1100, height: 760 });
    // Off every display: onto the nearest.
    expect(placeDesk({ left: -500, top: 300 }, { width: 800, height: 600 }, two, main)).toEqual({ x: 0, y: 300, width: 800, height: 600 });
  });
  it("is made smaller only when the display is", () => {
    const small = [{ x: 0, y: 0, width: 1024, height: 700 }];
    expect(placeDesk({ left: 50, top: 50 }, { width: 1400, height: 900 }, small, main)).toEqual({ x: 0, y: 0, width: 1024, height: 700 });
    // Never below the window's minimum, asked or not (where the display has room).
    expect(placeDesk({ left: 50, top: 50, width: 100, height: 100 }, { width: 1100, height: 760 }, one, main)).toEqual({ x: 50, y: 50, width: 390, height: 480 });
  });
  it("asked no place, it opens beside the main window", () => {
    expect(placeDesk({}, { width: 1100, height: 760 }, one, main)).toEqual({ x: 140, y: 140, width: 1100, height: 760 });
  });
  it("areaAt picks the display under the point, else the nearest", () => {
    expect(areaAt({ x: 2000, y: 10 }, two)).toBe(two[1]);
    expect(areaAt({ x: 1439, y: 100 }, two)).toBe(two[0]);
    expect(areaAt({ x: 5000, y: 5000 }, two)).toBe(two[1]);
    expect(areaAt({ x: 0, y: 0 }, [])).toBeNull();
  });
});

describe("desk-tabs: what the page sends", () => {
  it("deskControl's frame: a Desk's name, the kept one when left out", () => {
    expect(readDeskFrame(undefined)).toBe("mafold-desk");
    expect(readDeskFrame("mafold-desk")).toBe("mafold-desk");
    expect(readDeskFrame(deskFrame(5))).toBe("mafold-desk:5");
    expect([null, "", 1, DESK_DRAG_FRAME, `mafold-desk:${MAX_DESKS}`, { frame: "mafold-desk" }].map(readDeskFrame)).toEqual([null, null, null, null, null, null]);
  });
  it("deskDrag's action, deskPointer's point, and the event name", () => {
    expect(["show", "hide", "Show", "", undefined].map(readDeskDragAction)).toEqual(["show", "hide", null, null, null]);
    expect(readScreenPoint(12.5, -300)).toEqual({ x: 12.5, y: -300 });
    expect(readScreenPoint(NaN, 1)).toBeNull();
    expect(readScreenPoint(1, Infinity)).toBeNull();
    expect(readScreenPoint("1", 2)).toBeNull();
    expect(readScreenPoint(2e6, 2)).toBeNull();
    expect(readEventName("desk-event")).toBe("desk-event");
  });
});
