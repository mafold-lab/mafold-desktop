// Which agent may use which app, kept across restarts (computerRuns/allowed.ts).
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

vi.mock("../src/main/log", () => ({ log: () => {} }));

import { AllowedApps } from "../src/main/computerRuns/allowed";

it("keeps a yes by agent and app, until it is taken back; a yes to looking is no yes to more", () => {
  const file = join(mkdtempSync(join(tmpdir(), "allowed-")), "in", "apps.json");
  const a = new AllowedApps(file);
  expect(a.has("ada:lily", "org.notes", "yes")).toBe(false);
  a.add("ada:lily", { id: "org.notes", name: "Notes" }, "yes");
  a.add("ada:lily", { id: "org.term", name: "Terminal" }, "look");
  const b = new AllowedApps(file);
  expect(b.has("ada:lily", "org.notes", "yes")).toBe(true);
  expect(b.has("ada:lily", "org.notes", "look")).toBe(true);
  expect(b.has("ada:max", "org.notes", "yes")).toBe(false);
  expect([b.has("ada:lily", "org.term", "look"), b.has("ada:lily", "org.term", "yes")]).toEqual([true, false]);
  b.remove("ada:lily", "org.notes");
  expect(new AllowedApps(file).list()).toEqual([{ agent: "ada:lily", app: "org.term", name: "Terminal", look: true }]);
  writeFileSync(file, "{");
  expect(new AllowedApps(file).list()).toEqual([]);
});
