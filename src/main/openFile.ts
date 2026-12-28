// A Download that came in, opened in another program on this computer (cap
// `open-files`, ops 12-01: the Desk's "Can't open this file here" — 「Open with
// another app: Build it」). The page names the file by its token (savedFiles.ts)
// and says how: in the program the system opens that kind with, or after
// asking which. Never a file that would run as a program — an app, an
// installer, a script, a shortcut to one (`opensAsProgram`): those it only
// ever shows in their folder, whatever the page asks.
//
// "Which program" is the system's own question where it has one: Windows asks
// "How do you want to open this file?" (the `openas` verb); macOS has no such
// dialog for another program to call, so the shell asks in the system's open
// dialog, in Applications, and hands the file to the app picked (`open -a`).
// Linux has neither: the program the system picks.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { dialog, shell as electronShell, type BaseWindow } from "electron";

import type { Os } from "./chrome";
import { log } from "./log";
import { opensAsProgram, type OpenFileResult } from "../shared/desktopHost.generated";

/** The command that asks which program on `os`, then opens `path` in it —
 *  or, on macOS, opens it in the `app` already picked. Null: this OS has no
 *  way to ask, open it the default way. Pure, for the tests. */
export function openWithCommand(os: Os, path: string, app?: string): { file: string; args: string[]; env?: Record<string, string> } | null {
  if (os === "windows") {
    // The path goes in by the environment, not the command line: nothing in
    // its name is ever read as PowerShell.
    return {
      file: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", "Start-Process -FilePath $env:MAFOLD_OPEN_FILE -Verb OpenAs"],
      env: { MAFOLD_OPEN_FILE: path },
    };
  }
  if (os === "macos" && app) return { file: "/usr/bin/open", args: ["-a", app, path] };
  return null;
}

/** A program picked in the macOS dialog: an app bundle, still there. */
export const isAppBundle = (p: unknown): p is string => typeof p === "string" && /\.app\/?$/i.test(p) && existsSync(p);

export interface OpenFileDeps {
  os: Os;
  /** The window the macOS question sits on. */
  window: BaseWindow | null;
  /** The words of the macOS question (i18n.ts). */
  words: { title: (name: string) => string; button: string };
  /** e2e: record what would have opened, instead of opening it. */
  record?: (line: string) => void;
}

/** Open the saved file at `path` the way the page asked. */
export async function openSavedFile(path: string, how: "default" | "with", deps: OpenFileDeps): Promise<OpenFileResult> {
  if (opensAsProgram(basename(path))) return "refused";
  if (!existsSync(path)) return "missing";
  if (deps.record) {
    deps.record(`${how}\t${path}`);
    return "opened";
  }
  if (how === "with") {
    let app: string | undefined;
    if (deps.os === "macos") {
      const options: Electron.OpenDialogOptions = {
        title: deps.words.title(basename(path)),
        buttonLabel: deps.words.button,
        defaultPath: "/Applications",
        properties: ["openFile"],
        filters: [{ name: "Applications", extensions: ["app"] }],
      };
      const r = await (deps.window ? dialog.showOpenDialog(deps.window, options) : dialog.showOpenDialog(options));
      if (r.canceled || !r.filePaths[0]) return "cancelled";
      if (!isAppBundle(r.filePaths[0])) return "failed";
      app = r.filePaths[0];
    }
    const cmd = openWithCommand(deps.os, path, app);
    if (cmd) return run(cmd);
  }
  // openPath: "" once a program has it, else the system's reason.
  const err = await electronShell.openPath(path);
  if (err) log("open-files: openPath failed:", err);
  return err ? "failed" : "opened";
}

/** Windows' question stays up as long as the person takes; past a quarter of
 *  an hour it's dropped. */
function run(cmd: { file: string; args: string[]; env?: Record<string, string> }): Promise<OpenFileResult> {
  return new Promise((resolve) => {
    execFile(cmd.file, cmd.args, { windowsHide: true, timeout: 15 * 60_000, env: { ...process.env, ...cmd.env } }, (err) => {
      if (err) log("open-files:", cmd.file, "failed:", String(err));
      resolve(err ? "failed" : "opened");
    });
  });
}
