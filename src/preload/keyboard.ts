// The page's half of keeping the person's keyboard where it is while an
// agent's run presses in its tab (main/browserRuns/keyboard.ts, which calls
// these in this world). Chromium gives the keyboard to the tab a press lands
// in, held out of sight or not; here the page puts it back in the same beat,
// caret and all, and the page's own scripts never hear it go — an open @ list
// or a draft would act on that.

export interface KeyboardKeeper {
  /** A press is coming: what has the keyboard keeps it until `done`. */
  arm(): void;
  /** Take the keyboard back from a tab, if one took it. */
  back(): void;
  done(): void;
  /** The person is in the middle of a word their input method is composing. */
  composing(): boolean;
}

/** What has the keyboard, open shadow roots looked into — but a tab's own. */
function holder(): Element | null {
  let a = document.activeElement;
  while (a && a.tagName !== "WEBVIEW" && a.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  return a;
}

/** Set up before the page's scripts, so these listeners go first. */
export function keepKeyboard(): void {
  let composing = false;
  let armed = false;
  let had: Element | null = null;
  let caret: Range | null = null;
  let here = false;
  let left = false;

  const back = (): void => {
    if (!armed || !had?.isConnected) return;
    // Only from a tab: anywhere else, the person went there.
    const now = holder();
    if (now === had || now?.tagName !== "WEBVIEW") return;
    // Let go of first, or one tab doesn't hand it to another.
    (now as HTMLElement).blur();
    if (had === document.body) return;
    // A tab's own `focus()` is in the page's world: this is what it does.
    if (had.tagName === "WEBVIEW") had.shadowRoot?.querySelector("iframe")?.contentWindow?.focus();
    else (had as HTMLElement).focus({ preventScroll: true });
    const s = caret && getSelection();
    if (s && caret) {
      s.removeAllRanges();
      s.addRange(caret);
    }
  };

  for (const name of ["blur", "focus", "focusin", "focusout"]) {
    window.addEventListener(
      name,
      (e) => {
        if (!armed || !e.isTrusted) return;
        e.stopImmediatePropagation();
        if (e.target === window) left = name === "blur";
        // Once the page has the tab as what is focused.
        if (name === "blur") setTimeout(back, 0);
      },
      true,
    );
  }
  window.addEventListener("compositionstart", () => void (composing = true), true);
  window.addEventListener("compositionend", () => void (composing = false), true);
  // A word left without its end doesn't count for ever.
  window.addEventListener("keydown", (e) => void (composing &&= e.isComposing), true);

  const keeper: KeyboardKeeper = {
    arm() {
      had = holder();
      const s = getSelection();
      caret = (had as HTMLElement | null)?.isContentEditable && s?.rangeCount ? s.getRangeAt(0).cloneRange() : null;
      here = document.hasFocus();
      left = false;
      armed = true;
    },
    back,
    done() {
      back();
      armed = false;
      had = caret = null;
      // The window itself was left meanwhile: that, the page does hear.
      if (here && left && !document.hasFocus()) window.dispatchEvent(new Event("blur"));
    },
    composing: () => composing,
  };
  (globalThis as unknown as { __mfKeyboard: KeyboardKeeper }).__mfKeyboard = keeper;
}
