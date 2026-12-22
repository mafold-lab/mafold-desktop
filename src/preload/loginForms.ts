// A site's sign-in forms, for the passwords Mafold's browser keeps (cap
// `site-logins`, main/siteLogins/). Runs in the sites' own preload, in a world
// of its own, in a tab's main frame: it says where a sign-in field the person
// pressed is, puts in the login they picked, and says what they signed in with.
// It never asks for a login, and is given one only when they pick it. Only
// what the person does counts (`isTrusted`): a script pressing its own field
// gets nothing.

import type { IpcRenderer } from "electron";

import { IPC } from "../shared/desktopHost.generated";

const TYPED = 'input:not([type]), input[type="text"], input[type="email"], input[type="tel"], input[type="password"]';
const NAMED_USER = /user|login|account|identifier|e-?mail|phone|手机|账号|帳號/i;

const isInput = (n: unknown): n is HTMLInputElement => n instanceof HTMLInputElement && n.matches(TYPED);
const shows = (el: HTMLElement): boolean => {
  const r = el.getBoundingClientRect();
  return r.width >= 2 && r.height >= 2 && getComputedStyle(el).visibility !== "hidden";
};

export function watchLogins(ipc: IpcRenderer): void {
  /** Password fields met, a "show password" turning one into text included. */
  const known = new Set<HTMLInputElement>();
  /** The field the offer is for, and the login last put in. */
  let at: HTMLInputElement | null = null;
  const put = new WeakMap<HTMLInputElement, string>();
  let away = true;

  const isPassword = (el: HTMLInputElement): boolean => el.type === "password" || known.has(el);
  /** The fields that go with `el`: its form's, or its document's (a shadow
   *  root's) without one. */
  const together = (el: HTMLElement): HTMLInputElement[] => {
    const form = (el as HTMLInputElement).form ?? el.closest("form");
    const root = form ?? (el.getRootNode() as Document | ShadowRoot);
    return Array.from(root.querySelectorAll<HTMLInputElement>(TYPED)).filter((x) => shows(x) && (form || !x.form));
  };
  const hint = (el: HTMLInputElement): string => el.autocomplete || el.getAttribute("autocomplete") || "";
  /** The name's field: said to be, or the last one before the password. */
  const userField = (fields: HTMLInputElement[]): HTMLInputElement | null => {
    const text = fields.filter((f) => !isPassword(f));
    const said = text.find((f) => /\busername\b/.test(hint(f)));
    if (said) return said;
    const first = fields.findIndex(isPassword);
    if (first >= 0) return fields.slice(0, first).filter((f) => !isPassword(f)).at(-1) ?? null;
    return text.find((f) => NAMED_USER.test(`${f.name} ${f.id}`)) ?? null;
  };
  const passwords = (fields: HTMLInputElement[]) => fields.filter(isPassword);
  /** A form to make a password in: nothing kept belongs there. */
  const making = (pw: HTMLInputElement[]): boolean => pw.some((f) => hint(f).includes("new-password")) || pw.length > 2;

  const target = (e: Event): EventTarget | undefined => e.composedPath()[0];
  const leave = () => {
    if (away) return;
    away = true;
    ipc.send(IPC.siteLogin, { t: "away" });
  };

  const on = <K extends keyof WindowEventMap>(name: K, fn: (e: WindowEventMap[K]) => void) =>
    window.addEventListener(name, (e) => e.isTrusted && fn(e), { capture: true, passive: true });

  on("click", (e) => {
    const el = target(e);
    if (!isInput(el) || el.disabled || el.readOnly || !shows(el)) return;
    if (el.value && put.get(el) !== el.value) return;
    const fields = together(el);
    const pw = passwords(fields);
    if (making(pw) || !(isPassword(el) || userField(fields) === el)) return;
    // A name with no password beside it: only one that says it signs in.
    if (!pw.length && !/\b(username|webauthn)\b/.test(hint(el)) && !NAMED_USER.test(`${el.name} ${el.id}`)) return;
    const r = el.getBoundingClientRect();
    at = el;
    away = false;
    ipc.send(IPC.siteLogin, { t: "field", box: { x: r.x, y: r.y, width: r.width, height: r.height } });
  });

  on("input", (e) => {
    const el = target(e);
    if (isInput(el) && el.type === "password") known.add(el);
    leave();
  });
  on("focusout", () => {
    // To another window, the page's own list of logins among them, isn't away.
    if (document.hasFocus()) leave();
  });
  on("scroll", leave);
  on("resize", leave);
  on("pagehide", leave);
  on("change", (e) => {
    const el = target(e);
    // A sign-in that asks for the name on a page of its own.
    if (isInput(el) && el.value && !isPassword(el) && userField(together(el)) === el) ipc.send(IPC.siteLogin, { t: "user", user: el.value });
  });

  /** What they signed in with, before the site has said whether it was right. */
  const signedIn = (from: HTMLElement) => {
    const fields = together(from);
    const pw = passwords(fields).filter((f) => f.value);
    if (!pw.length) return;
    // To change one: the new password, not the old.
    const made = pw.find((f) => hint(f).includes("new-password")) ?? (pw.length > 1 ? pw[1] : pw[0]);
    ipc.send(IPC.siteLogin, { t: "submit", user: userField(fields)?.value ?? "", pass: made.value });
  };
  on("submit", (e) => e.target instanceof HTMLFormElement && signedIn(e.target));
  on("keydown", (e) => {
    const el = target(e);
    if (e.key === "Escape") leave();
    if (e.key === "Enter" && isInput(el) && isPassword(el)) signedIn(el);
  });
  // A button outside any form, or one a form doesn't submit by.
  on("click", (e) => {
    const el = target(e);
    const b = el instanceof Element ? el.closest<HTMLElement>('button, input[type="button"], input[type="submit"], [role="button"]') : null;
    if (b) signedIn(b);
  });

  ipc.on(IPC.siteLoginAsk, () => {
    const fields = [...Array.from(document.querySelectorAll<HTMLInputElement>('input[type="password"]')), ...[...known].filter((k) => k.isConnected)];
    ipc.send(IPC.siteLogin, { t: "state", form: fields.some(shows) });
  });
  ipc.on(IPC.siteLoginFill, (_e, l: { origin: string; user: string; pass: string }) => {
    const el = at;
    at = null;
    away = true;
    if (!el?.isConnected || location.origin !== l.origin) return;
    const fields = together(el);
    const set = (f: HTMLInputElement, v: string) => {
      f.value = v;
      put.set(f, v);
      f.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      f.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    };
    const user = userField(fields);
    if (user && l.user) set(user, l.user);
    const pw = passwords(fields)[0];
    if (pw) {
      known.add(pw);
      set(pw, l.pass);
    } else if (user && l.user) ipc.send(IPC.siteLogin, { t: "user", user: l.user });
  });
}
