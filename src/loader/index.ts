// What the binary starts with. The shell's own JavaScript — the main process
// and the preloads — comes in the app, and since 12-23 (ops: «感觉每次都发新版
// 是一个很麻烦的操作») also as `desktop.js@<n>`: 0.6 MB the app fetches by itself,
// with no build, signature or notarization of a whole app around it. This file
// picks which one runs, and only that:
//
//   1. the newest bundle on this computer that is signed by us, built for this
//      binary's native half (js-abi.json) and not known to be bad (state.ts);
//   2. else the JavaScript inside the binary.
//
// It also fetches the next one, itself. The main process shows what is staged
// and offers the restart (updater.ts), but if a revision could break the
// fetching, no later one could ever repair it.
//
// A revision that doesn't come up is given up on the spot and Mafold starts
// again without it: one that throws, or hasn't said `started` within a minute.
// One that kills the process twice before it has been up STAYED_MS likewise
// (state.ts counts).
//
// The entry has to be in app.asar: the fuses (electron-builder.yml) load
// nothing else first, and macOS and Windows check the archive's hash. What this
// file runs from outside it, it has checked itself.
//
// This file and handle.ts are in every binary for good. They change only with
// one: a change here moves the abi (scripts/js-abi.mjs).

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import Module from "node:module";
import { dirname, join } from "node:path";
import { app, net } from "electron";

import { abi } from "../../js-abi.json";
import { resolveConfig } from "../main/config";
import { initLog, log } from "../main/log";
import { readUpdateChannel } from "../main/updateChannel";
import { MAIN, openBundle, type Bundle } from "./bundle";
import { fetchNewer } from "./fetch";
import { lend } from "./handle";
import { Store } from "./state";

const START_MS = 60_000;
const STAYED_MS = 10_000;
const FIRST_CHECK_MS = 15_000;
const EVERY_MS = 60 * 60_000;

/** The files Chromium and Node read by path, as the signed bundle has them.
 *  The main process isn't one of them: it runs from the bytes just checked. */
function writeOut(folder: string, files: Bundle["files"]): void {
  for (const [name, text] of Object.entries(files)) {
    if (name === MAIN) continue;
    const file = join(folder, name);
    let has: string | null = null;
    try {
      has = readFileSync(file, "utf8");
    } catch {
      /* the first start */
    }
    if (has === text) continue;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

type Compiles = Module & { _compile(code: string, file: string): void; paths: string[] };

/** Run `code` as the main process at `file`: `__dirname` is the bundle's, and
 *  what it requires (electron-updater) is the binary's. */
function run(code: string, file: string): void {
  const m = new Module(file) as Compiles;
  m.filename = file;
  m.paths = (Module as unknown as { _nodeModulePaths(from: string): string[] })._nodeModulePaths(app.getAppPath());
  m._compile(code, file);
}

function boot(): void {
  const cfg = resolveConfig(process.env, app.isPackaged);
  if (cfg.test?.userData) app.setPath("userData", cfg.test.userData);
  // A second Mafold only hands its link over and goes: nothing it does here
  // may count as a start. (The main process asks again and is told yes.)
  if (!app.requestSingleInstanceLock()) return app.quit();

  // Unpackaged, only e2e fetches bundles, signed by a key of its own.
  const key = app.isPackaged ? undefined : process.env.MAFOLD_DESKTOP_TEST_JS_KEY;
  const on = app.isPackaged || !!key;
  const builtIn = () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("../main/index.js");
  };
  if (!on) return builtIn();

  const binary = app.getVersion();
  const userData = app.getPath("userData");
  initLog(app.getPath("logs"));
  const store = new Store(userData, binary);
  const signed = { abi, binary, ...(key ? { key } : {}) };

  let bundle: Bundle | null = null;
  for (let rev = store.next(); rev !== null && !bundle; ) {
    try {
      bundle = openBundle(readFileSync(store.file(rev)), { ...signed, rev });
      writeOut(store.folder(rev), bundle.files);
    } catch (e) {
      bundle = null;
      log(`desktop.js@${rev} can't be used:`, e);
      store.fail(rev);
      rev = store.next();
    }
  }
  const rev = bundle?.rev ?? 0;
  if (rev) log(`running desktop.js@${rev} on ${binary}`);

  let up = !rev; // the binary's own JavaScript is never given up
  const giveUp = (why: unknown) => {
    if (up) return;
    up = true;
    log(`desktop.js@${rev} did not start, going back:`, why);
    store.fail(rev);
    // Under e2e the restart is written down instead, as updater.ts's is.
    if (cfg.test?.externalLog) appendFileSync(cfg.test.externalLog, "js\trestart\n");
    else app.relaunch();
    app.exit(0);
  };
  if (rev) {
    process.on("uncaughtException", giveUp);
    process.on("unhandledRejection", giveUp);
    void app.whenReady().then(() => setTimeout(() => giveUp("nothing heard in a minute"), START_MS).unref());
  }

  const heard: ((rev: number) => void)[] = [];
  const newest = () => store.state.revs[0]?.rev ?? 0;
  const staged = () => (newest() > rev ? newest() : null);
  let asking: Promise<void> | null = null;
  const check = () =>
    (asking ??= app
      .whenReady()
      .then(() =>
        fetchNewer({ api: cfg.apiOrigin, lane: readUpdateChannel(userData) === "beta" ? "nightly" : "stable", have: Math.max(newest(), rev), bad: store.state.bad, ...signed }, (url, init) => net.fetch(url, init)),
      )
      .then((got) => {
        if (!got) return;
        store.add(got.rev, got.raw);
        log(`desktop.js@${got.rev} is here: the next start runs it`);
        for (const fn of heard) fn(got.rev);
      })
      .catch((e) => log("desktop.js check failed:", e))
      .finally(() => (asking = null)));
  setTimeout(() => void check(), FIRST_CHECK_MS).unref();
  setInterval(() => void check(), EVERY_MS).unref();

  lend({
    rev,
    started: () => {
      if (up) return;
      up = true;
      process.off("uncaughtException", giveUp);
      process.off("unhandledRejection", giveUp);
      const stayed = () => store.ok(rev);
      setTimeout(stayed, STAYED_MS).unref();
      app.once("before-quit", stayed); // closed by the person, not by a crash
    },
    check,
    staged,
    onStaged: (fn) => void heard.push(fn),
  });

  if (!bundle) return builtIn();
  try {
    run(bundle.files[MAIN], join(store.folder(rev), MAIN));
  } catch (e) {
    giveUp(e);
  }
}

boot();
