// Chrome's sign-ins where only Chrome can read them (Windows: App-Bound
// Encryption ties its cookie key to Chrome itself), through the Mafold Browser
// Import extension (browser-ext/).
//
// An import opens Chrome in the profile picked, on the extension's page (or its
// place in the store first), and waits for the person to press Share there.
// After that the extension hands the shared sites' cookies over again when they
// change, and BrowserProfiles keeps them in step as it does on a Mac.
//
// Which Chrome profile a hand-over is from: the page was opened there by us
// with a word only it has (the nonce), and it says the extension's own name for
// that install (`install`), which is kept and stands for the profile from then on.

import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { log } from "../../log";
import type { BrowserCookie } from "../cookies";
import { ImportDoor, type Line } from "./door";
import { extensionIn, installHost, openInChrome, removeHost, storeUrl, STORE_ID, type ChromePlace } from "./install";
import { PROTOCOL, type Said } from "./wire";

/** How long Chrome is waited for: adding an extension takes a person a while. */
const ASK_MS = 10 * 60_000;
/** Chrome writes down that it has an extension some seconds after. */
const SEEN_TRIES = 30;

/** What to keep in step from a Chrome profile: every site, some, or none. */
export type Scope = { sites: string[] | null } | null;

/** The person shared: the cookies, and how it went, for the page to say. */
export interface Shared {
  cookies: BrowserCookie[];
  done(scope: Scope): void;
}

export interface ExtensionOptions {
  /** A folder of the app's data. */
  dir: string;
  /** The host program as built (dist/native). */
  built: string;
  chrome: ChromePlace;
  scope(source: string): Scope;
  sync(source: string, cookies: BrowserCookie[]): Promise<void>;
}

interface Ask {
  profile: string;
  sites: string[] | null;
  nonce: string;
  answer(s: Shared | null): void;
  /** The page is up in Chrome: it isn't opened a second time. */
  shown: boolean;
}

export class ChromeExtension {
  private readonly door: ImportDoor;
  private ask: Ask | null = null;
  private readonly file: string;
  private installs: Record<string, string> = {};

  constructor(private readonly o: ExtensionOptions) {
    this.file = join(o.dir, "installs.json");
    this.door = new ImportDoor(o.dir, o.chrome.windows, (line) => this.come(line));
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as Record<string, unknown>;
      for (const [k, v] of Object.entries(raw)) if (typeof v === "string") this.installs[k] = v;
    } catch {
      // None yet.
    }
  }

  /** Be there for Chrome: the host where it looks, the door open. */
  async listen(): Promise<void> {
    await this.door.open();
    await installHost(this.o.dir, this.o.built, this.o.chrome);
  }

  /** Nothing is brought in any more. */
  async stop(): Promise<void> {
    this.cancel();
    this.door.close();
    await removeHost(this.o.chrome);
  }

  close(): void {
    this.cancel();
    this.door.close();
  }

  cancel(): void {
    this.ask?.answer(null);
  }

  /** Ask for `sites` (null: all) of the Chrome profile in folder `profile`.
   *  `declined`: the person said no, or nothing, or it was called off.
   *  `extension`: it isn't in that profile, and there is nowhere to send them. */
  async request(profile: string, sites: string[] | null): Promise<Shared | "busy" | "declined" | "extension"> {
    if (this.ask) return "busy";
    let ask!: Ask;
    const answered = new Promise<Shared | null>((resolve) => {
      ask = { profile, sites, nonce: randomBytes(16).toString("hex"), shown: false, answer: resolve };
      this.ask = ask;
    });
    const late = setTimeout(() => ask.answer(null), ASK_MS);
    try {
      await this.listen();
      const id = extensionIn(join(this.o.chrome.base, profile));
      if (id) this.show(ask, id);
      else if (!STORE_ID || !openInChrome(this.o.chrome, profile, storeUrl(STORE_ID))) {
        log("chrome extension: not in the profile, and no store page to open");
        return "extension";
      }
      return (await answered) ?? "declined";
    } finally {
      clearTimeout(late);
      if (this.ask === ask) this.ask = null;
    }
  }

  private show(ask: Ask, id: string): void {
    if (ask.shown) return;
    ask.shown = true;
    if (!openInChrome(this.o.chrome, ask.profile, `chrome-extension://${id}/import.html#${ask.nonce}`)) ask.answer(null);
  }

  /** Just added, somewhere: the page, once Chrome says it is in the profile asked for. */
  private async added(): Promise<void> {
    const ask = this.ask;
    for (let i = 0; ask && i < SEEN_TRIES && this.ask === ask && !ask.shown; i++) {
      const id = extensionIn(join(this.o.chrome.base, ask.profile));
      if (id) return this.show(ask, id);
      await new Promise((r) => setTimeout(r, 1_000));
    }
  }

  private come(line: Line): void {
    line.onSaid = (s) => {
      if (s.type !== "hello") return line.end({ type: "none" });
      if (s.why === "installed") {
        line.end({ type: "none" });
        void this.added();
      } else if (s.why === "page") this.page(line, s);
      else this.sync(line, s.install);
    };
  }

  private page(line: Line, hello: Extract<Said, { type: "hello" }>): void {
    const ask = this.ask;
    if (!ask || hello.nonce !== ask.nonce) return line.end({ type: "none" });
    line.answer({ type: "offer", v: PROTOCOL, sites: ask.sites });
    line.onGone = () => {
      // The tab was closed on the question: that is a no.
      if (this.ask === ask) ask.answer(null);
    };
    line.onSaid = (s) => {
      if (s.type !== "cookies" || this.ask !== ask) {
        ask.answer(null);
        return line.end({ type: "none" });
      }
      line.onSaid = () => {};
      line.onGone = () => {};
      this.remember(hello.install, ask.profile);
      ask.answer({ cookies: s.cookies, done: (scope) => line.end(scope ? { type: "ok", sites: scope.sites } : { type: "failed" }) });
    };
  }

  private sync(line: Line, install: string): void {
    const profile = this.installs[install];
    const source = `chrome:${profile}`;
    const scope = profile === undefined ? null : this.o.scope(source);
    if (!scope) {
      if (profile !== undefined) this.remember(install, null);
      return line.end({ type: "stop" });
    }
    line.answer({ type: "follow", v: PROTOCOL, sites: scope.sites });
    line.onSaid = (s) => {
      line.onSaid = () => {};
      if (s.type !== "cookies") return line.end({ type: "none" });
      void this.o.sync(source, s.cookies).then(
        () => line.end({ type: "ok", sites: scope.sites }),
        (err: unknown) => {
          log("chrome extension: sync failed:", String(err));
          line.end({ type: "failed" });
        },
      );
    };
  }

  private remember(install: string, profile: string | null): void {
    // One install per Chrome profile: added again, it has a new name.
    for (const [k, v] of Object.entries(this.installs)) if (v === profile || k === install) delete this.installs[k];
    if (profile !== null) this.installs[install] = profile;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify(this.installs), { mode: 0o600 });
    } catch (err) {
      log("chrome extension: installs not saved:", String(err));
    }
  }
}
