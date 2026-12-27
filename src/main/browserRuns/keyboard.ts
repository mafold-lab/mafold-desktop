// The keyboard stays with the person while a run presses in its tab (ops
// 12-26 「当他操作browser的时候 经常我打字会被中断」). Chromium gives the
// keyboard to whichever tab a press lands in — a real press, a touch, by the
// protocol or by Electron, the tab out of sight or not — so from then on what
// the person typed in a chat went into the agent's page. Nothing turns that
// off, so around each press:
//   - it waits for a pause in the person's typing, and for the word their
//     input method is composing, which losing the keyboard would cut short —
//     not for ever: past a limit it goes on;
//   - the page puts the keyboard back at once (preload/keyboard.ts);
//   - a key that still reaches the agent's tab in between never gets to the
//     site: it is typed where the person was.

import { app, webContents as electronWebContents, type Input, type WebContents } from "electron";

import { KEY_CODES } from "../pageScripts";
import { unsealed } from "../sites";
import type { KeyboardKeeper } from "../../preload/keyboard";

/** Electron's own isolated world, where the preloads run. */
const PRELOAD_WORLD = 999;
/** No key for this long is a pause between two keys, not inside a word. */
const PAUSE_MS = 200;
/** The longest a press waits for a pause, and for a composed word. */
const PAUSE_MAX_MS = 2_000;
const COMPOSE_MAX_MS = 10_000;
/** How long after a press the keyboard is watched, when the page isn't done
 *  with it sooner (its own dialog is open). */
const HELD_MS = 300;
/** A page that doesn't answer doesn't stop the run. */
const ASK_MS = 200;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface TypedAt {
  at: number;
  composing: boolean;
}

/** How long a press goes on waiting for the person, 0 when it needn't. */
export function waitFor(now: number, since: number, typed: TypedAt | undefined, composing: boolean): number {
  if ((composing || typed?.composing) && now - since < COMPOSE_MAX_MS) return 50;
  const quiet = typed ? now - typed.at : PAUSE_MS;
  return quiet < PAUSE_MS && now - since < PAUSE_MAX_MS ? PAUSE_MS - quiet : 0;
}

/** A key as `sendInputEvent` takes it: its name, and its character if it
 *  types one. Null for a key that is nothing by itself (Shift). */
export function keyAgain(input: Pick<Input, "key" | "control" | "meta" | "alt">): { keyCode: string; char?: string } | null {
  const named = KEY_CODES[(input.key === " " ? "Space" : input.key) as keyof typeof KEY_CODES];
  if ([...input.key].length > 1) return named ? { keyCode: named, ...(input.key === "Enter" ? { char: "\r" } : {}) } : null;
  const types = !input.control && !input.meta;
  return { keyCode: named ?? input.key, ...(types ? { char: input.key } : {}) };
}

export class Keyboard {
  /** The person's last key in each page. */
  private readonly typed = new WeakMap<WebContents, TypedAt>();
  /** One press at a time in each window's page, whichever run's. */
  private readonly turns = new WeakMap<WebContents, Promise<unknown>>();

  /** `held`: a run has this tab, so its keys are the agent's. */
  constructor(private readonly held: (c: WebContents) => boolean) {
    app.on("web-contents-created", (_e, c) => this.watch(c));
  }

  private watch(c: WebContents): void {
    c.on("before-input-event", (_e, input) => {
      if (input.type === "keyDown" && !this.held(c)) this.typed.set(c, { at: Date.now(), composing: input.isComposing });
    });
  }

  /** Press in `c`, the person's keyboard left where it is. `press` sends it,
   *  and settles once the page is done with it. */
  async keep(c: WebContents, press: () => Promise<unknown>): Promise<void> {
    const host = c.hostWebContents;
    if (!host || host.isDestroyed()) return this.sent(press);
    const turn = (this.turns.get(host) ?? Promise.resolve()).then(() => this.around(c, host, press));
    this.turns.set(host, turn.catch(() => undefined));
    return turn;
  }

  private sent(press: () => Promise<unknown>): void {
    void press().catch(() => undefined);
  }

  private async around(c: WebContents, host: WebContents, press: () => Promise<unknown>): Promise<void> {
    // The person is in this very tab: theirs is the keyboard it has.
    if (c.isDestroyed() || (await this.isIn(c, host))) return this.sent(press);
    const theirs = this.lastTyped(host);
    const caught: Input[] = [];
    const guard = (e: Electron.Event, input: Input) => {
      if (input.type !== "keyDown") return;
      e.preventDefault();
      caught.push(input);
    };
    await this.ask(host, "arm()");
    c.on("before-input-event", guard);
    try {
      const done = press();
      void this.ask(host, "back()");
      await Promise.race([done.catch(() => undefined), sleep(HELD_MS)]);
      await this.ask(host, "back()");
    } finally {
      await this.ask(host, "done()");
      if (!c.isDestroyed()) c.off("before-input-event", guard);
      for (const input of caught) this.again(theirs, input);
    }
  }

  /** Once the person pauses, so that a press in `c` takes nothing from them —
   *  unless they are in `c` itself. */
  async pause(c: WebContents): Promise<void> {
    const host = c.hostWebContents;
    const since = Date.now();
    while (host && !host.isDestroyed()) {
      const theirs = this.lastTyped(host);
      const composing = await Promise.all([...new Set([host, theirs])].map((p) => this.ask<boolean>(p, "composing()")));
      const ms = waitFor(Date.now(), since, this.typed.get(theirs), composing.includes(true));
      if (ms <= 0) return;
      await sleep(ms);
    }
  }

  /** The window's page, or the site in it the person typed in after it. */
  private lastTyped(host: WebContents): WebContents {
    let last = host;
    for (const c of this.guests(host)) if ((this.typed.get(c)?.at ?? 0) > (this.typed.get(last)?.at ?? 0)) last = c;
    return last;
  }

  private guests(host: WebContents): WebContents[] {
    return electronWebContents
      .getAllWebContents()
      .filter((c) => !c.isDestroyed() && c.hostWebContents === host && !this.held(c));
  }

  private async isIn(c: WebContents, host: WebContents): Promise<boolean> {
    const at = await answered(host.executeJavaScript("document.activeElement?.tagName === 'WEBVIEW' ? document.activeElement.getWebContentsId() : 0"));
    return at === c.id;
  }

  private ask<T>(c: WebContents, call: `${keyof KeyboardKeeper}()`): Promise<T | null> {
    if (c.isDestroyed()) return Promise.resolve(null);
    return answered(unsealed(c).executeJavaScriptInIsolatedWorld(PRELOAD_WORLD, [{ code: `globalThis.__mfKeyboard?.${call}` }]) as Promise<T>);
  }

  private again(c: WebContents, input: Input): void {
    const key = keyAgain(input);
    if (!key || c.isDestroyed()) return;
    const real = unsealed(c);
    const modifiers = input.modifiers as Electron.InputEvent["modifiers"];
    real.sendInputEvent({ type: "keyDown", keyCode: key.keyCode, modifiers });
    if (key.char) real.sendInputEvent({ type: "char", keyCode: key.char, modifiers });
    real.sendInputEvent({ type: "keyUp", keyCode: key.keyCode, modifiers });
  }
}

const answered = <T>(p: Promise<T>): Promise<T | null> => Promise.race([p.catch(() => null), sleep(ASK_MS).then(() => null)]);
