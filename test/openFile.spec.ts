// A saved Download opened in another program (openFile.ts, cap `open-files`):
// the system's own question of which program, never a file that runs as one.
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ opened: [] as string[], picked: null as string | null, openErr: "" }));
vi.mock("electron", () => ({
  shell: { openPath: async (p: string) => (env.opened.push(p), env.openErr) },
  dialog: { showOpenDialog: async () => (env.picked ? { canceled: false, filePaths: [env.picked] } : { canceled: true, filePaths: [] }) },
}));

import { isAppBundle, openSavedFile, openWithCommand } from "../src/main/openFile";

const dir = mkdtempSync(join(tmpdir(), "open-file-"));
const file = (name: string) => {
  const p = join(dir, name);
  writeFileSync(p, "x");
  return p;
};
const words = { title: (n: string) => `Open “${n}”`, button: "Open" };

beforeEach(() => {
  env.opened = [];
  env.picked = null;
  env.openErr = "";
});

describe("the command that asks which program", () => {
  it("Windows: the system's own question, the path by the environment only", () => {
    const c = openWithCommand("windows", "C:\\Users\\a\\Downloads\\a'; calc; '.docx")!;
    expect(c.file).toBe("powershell.exe");
    expect(c.args.join(" ")).not.toContain("calc");
    expect(c.args.at(-1)).toBe("Start-Process -FilePath $env:MAFOLD_OPEN_FILE -Verb OpenAs");
    expect(c.env).toEqual({ MAFOLD_OPEN_FILE: "C:\\Users\\a\\Downloads\\a'; calc; '.docx" });
  });

  it("macOS: the app picked, then the file", () => {
    expect(openWithCommand("macos", "/Users/a/Downloads/deck.key", "/Applications/Keynote.app")).toEqual({ file: "/usr/bin/open", args: ["-a", "/Applications/Keynote.app", "/Users/a/Downloads/deck.key"] });
    expect(openWithCommand("macos", "/x/deck.key")).toBeNull();
  });

  it("Linux has no question to ask", () => {
    expect(openWithCommand("linux", "/x/deck.key", "/whatever")).toBeNull();
  });

  it("only an app bundle that is there counts as picked", () => {
    const app = join(dir, "Keynote.app");
    mkdirSync(app, { recursive: true });
    expect(isAppBundle(app)).toBe(true);
    expect(isAppBundle(join(dir, "Gone.app"))).toBe(false);
    expect(isAppBundle(file("notes.txt"))).toBe(false);
    expect(isAppBundle(undefined)).toBe(false);
  });
});

describe("opening it", () => {
  it("in the system's program", async () => {
    const p = file("deck.key");
    expect(await openSavedFile(p, "default", { os: "macos", window: null, words })).toBe("opened");
    expect(env.opened).toEqual([p]);
  });

  it("never a program, whatever the page asks", async () => {
    for (const name of ["Setup.exe", "run.command", "a.sh", "link.webloc", "x.bat", "noext"]) {
      expect(await openSavedFile(file(name), "default", { os: "macos", window: null, words }), name).toBe("refused");
      expect(await openSavedFile(file(name), "with", { os: "windows", window: null, words }), name).toBe("refused");
    }
    expect(env.opened).toEqual([]);
  });

  it("a file that isn't there any more", async () => {
    expect(await openSavedFile(join(dir, "moved.key"), "default", { os: "macos", window: null, words })).toBe("missing");
  });

  it("no program for it says so", async () => {
    env.openErr = "no application";
    expect(await openSavedFile(file("data.weird"), "default", { os: "linux", window: null, words })).toBe("failed");
  });

  it("macOS Open With…: closing the choice opens nothing; a file instead of an app fails", async () => {
    const p = file("deck2.key");
    expect(await openSavedFile(p, "with", { os: "macos", window: null, words })).toBe("cancelled");
    env.picked = file("not-an-app.txt");
    expect(await openSavedFile(p, "with", { os: "macos", window: null, words })).toBe("failed");
    expect(env.opened).toEqual([]);
  });

  it("Linux Open With… is the system's program", async () => {
    const p = file("deck3.key");
    expect(await openSavedFile(p, "with", { os: "linux", window: null, words })).toBe("opened");
    expect(env.opened).toEqual([p]);
  });

  it("under e2e it is written down instead", async () => {
    const lines: string[] = [];
    const p = file("deck4.key");
    expect(await openSavedFile(p, "with", { os: "macos", window: null, words, record: (l) => lines.push(l) })).toBe("opened");
    expect(lines).toEqual([`with\t${p}`]);
    expect(env.opened).toEqual([]);
  });
});
