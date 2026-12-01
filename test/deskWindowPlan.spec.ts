import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { DeskInbox, readDeskWindow, writeDeskWindow } from "../src/main/deskWindowPlan";
import { readDeskOpen, readEventName } from "../src/main/validate";
import { MAX_DESK_OPEN } from "../src/shared/desktopHost.generated";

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
