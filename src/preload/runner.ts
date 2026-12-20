// The page an agent's program runs in (cap `browser-runs`, main
// browserRuns/runner.ts): its one way out. A call is JSON the shell checks
// against the run this page belongs to; nothing else of Electron reaches the
// program. Bundled into one file with the names it uses (scripts/build.mjs).

import { contextBridge, ipcRenderer } from "electron";

import { MAX_CALL, MAX_LOG_LINE, RUN_CALL, RUN_LOG } from "../main/browserRuns/channels";

contextBridge.exposeInMainWorld("mafoldRun", {
  call: (json: string): Promise<string> => ipcRenderer.invoke(RUN_CALL, String(json).slice(0, MAX_CALL)),
  log: (text: string): void => ipcRenderer.send(RUN_LOG, String(text).slice(0, MAX_LOG_LINE)),
});
