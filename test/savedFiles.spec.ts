import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isSavedToken, MAX_KEPT, SavedFiles } from "../src/main/savedFiles";

const LINK = "blob:https://mafold.com/0f8fad5b-d9cb-469f-a165-70867728950e";

afterEach(() => vi.useRealTimers());

describe("SavedFiles", () => {
  it("gives the page a token for the file its link became, asked before or after it is in", async () => {
    const files = new SavedFiles(null, Date.now, () => true);
    const early = files.waitFor(LINK, 5000);
    const token = files.saved(LINK, "/Downloads/pitchbook.html");
    expect(await early).toBe(token);
    expect(isSavedToken(token)).toBe(true);
    expect(files.pathOf(token)).toBe("/Downloads/pitchbook.html");

    const other = `${LINK}x`;
    const late = files.saved(other, "/Downloads/b.pdf");
    expect(await files.waitFor(other, 5000)).toBe(late);
  });

  it("answers null for a hand-over that didn't save, or never came", async () => {
    vi.useFakeTimers();
    const files = new SavedFiles(null, Date.now, () => true);
    const cancelled = files.waitFor(LINK, 5000);
    files.failed(LINK);
    expect(await cancelled).toBeNull();
    const never = files.waitFor(`${LINK}y`, 5000);
    vi.advanceTimersByTime(5000);
    expect(await never).toBeNull();
  });

  it("forgets a file that was moved or deleted", () => {
    const there = new Set(["/Downloads/a.html"]);
    const files = new SavedFiles(null, Date.now, (p) => there.has(p));
    const token = files.saved(LINK, "/Downloads/a.html");
    there.clear();
    expect(files.pathOf(token)).toBeNull();
    there.add("/Downloads/a.html");
    expect(files.pathOf(token)).toBeNull();
  });

  it("keeps an incognito tab's file for this launch only", () => {
    const dir = mkdtempSync(join(tmpdir(), "saved-files-"));
    const files = new SavedFiles(dir, Date.now, () => true);
    const kept = files.keep("/Downloads/a.pdf");
    const fleeting = files.keep("/Downloads/b.pdf", false);
    expect(files.pathOf(fleeting)).toBe("/Downloads/b.pdf");
    const next = new SavedFiles(dir, Date.now, () => true);
    expect(next.pathOf(kept)).toBe("/Downloads/a.pdf");
    expect(next.pathOf(fleeting)).toBeNull();
  });

  it("remembers across launches, newest MAX_KEPT, and names nothing it didn't save", () => {
    const dir = mkdtempSync(join(tmpdir(), "saved-files-"));
    const first = new SavedFiles(dir, Date.now, () => true);
    const tokens = Array.from({ length: MAX_KEPT + 1 }, (_, i) => first.saved(`${LINK}${i}`, `/Downloads/${i}.html`));
    const next = new SavedFiles(dir, Date.now, () => true);
    expect(next.pathOf(tokens[0])).toBeNull();
    expect(next.pathOf(tokens[MAX_KEPT])).toBe(`/Downloads/${MAX_KEPT}.html`);
    expect(next.pathOf("0".repeat(32))).toBeNull();
    writeFileSync(join(dir, "saved-files.json"), "{not json");
    expect(new SavedFiles(dir, Date.now, () => true).pathOf(tokens[MAX_KEPT])).toBeNull();
  });
});
