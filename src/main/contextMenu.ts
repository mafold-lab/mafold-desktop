// Electron shows no context menu by default. This is the browser's ordinary
// one — spelling, edit actions, links, images — for the places the page does
// not draw its own (where the page handles `contextmenu` itself, Chromium never
// asks us).

import { BrowserWindow, clipboard, Menu, type BaseWindow, type MenuItemConstructorOptions, type WebContents } from "electron";

import { isExternalUrl } from "./policy";
import type { Shell } from "./shell";

/** The window `contents` is drawn in, which its menu goes up over. A site's
 *  is its page's; the main window's page is a view in it (window.ts), not a
 *  BrowserWindow's own; every other page here — a conversation's window, the
 *  Desk's either way — is one's. Never just the main window: a menu goes up
 *  over the window it names, and named the main one, a right-click in the
 *  Desk brought the main window up over it (ops 12-01). */
export function menuWindowOf(contents: WebContents, shell: Pick<Shell, "page" | "window">): BaseWindow | undefined {
  const page = contents.getType() === "webview" ? contents.hostWebContents : contents;
  if (!page || page.isDestroyed()) return undefined;
  if (page === shell.page) return shell.window && !shell.window.isDestroyed() ? shell.window : undefined;
  return BrowserWindow.fromWebContents(page) ?? undefined;
}

/** `inspect`: a site's, for DevTools at a point of it (sites.ts). */
export function attachContextMenu(contents: WebContents, shell: Shell, inspect?: (x: number, y: number) => void): void {
  contents.on("context-menu", (_e, p) => {
    // An agent's right press: the menu would come up over the person's work.
    if (shell.browserRuns?.works(contents)) return;
    const t = (k: string) => shell.strings.t(k);
    const items: MenuItemConstructorOptions[] = [];

    if (p.misspelledWord) {
      for (const s of p.dictionarySuggestions.slice(0, 5)) {
        items.push({ label: s, click: () => contents.replaceMisspelling(s) });
      }
      items.push({
        label: t("desktop.context.learnSpelling"),
        click: () => contents.session.addWordToSpellCheckerDictionary(p.misspelledWord),
      });
      items.push({ type: "separator" });
    }

    // A site on a tab: where the toolbar's buttons are, on the page itself.
    if (contents.getType() === "webview") {
      const nav = contents.navigationHistory;
      items.push(
        { label: t("desktop.context.back"), enabled: nav.canGoBack(), click: () => nav.goBack() },
        { label: t("desktop.context.forward"), enabled: nav.canGoForward(), click: () => nav.goForward() },
        { label: t("desktop.menu.reload"), click: () => contents.reload() },
        { type: "separator" },
      );
    }

    if (p.linkURL && isExternalUrl(p.linkURL)) {
      if (shell.isSubscribed("open-link") && /^https?:/.test(p.linkURL)) {
        items.push({ label: t("desktop.context.openInTab"), click: () => shell.openTab(p.linkURL, contents) });
      }
      items.push({ label: t("desktop.context.openLink"), click: () => shell.openExternal(p.linkURL, "context-menu") });
      items.push({ label: t("desktop.context.copyLink"), click: () => clipboard.writeText(p.linkURL) });
      items.push({ type: "separator" });
    }

    if (p.mediaType === "image" && p.srcURL) {
      items.push({ label: t("desktop.context.copyImage"), click: () => contents.copyImageAt(p.x, p.y) });
      if (/^https?:/.test(p.srcURL)) items.push({ label: t("desktop.context.saveImage"), click: () => contents.downloadURL(p.srcURL) });
      items.push({ type: "separator" });
    }

    if (p.isEditable) {
      items.push(
        { role: "cut", label: t("desktop.menu.cut"), enabled: p.editFlags.canCut },
        { role: "copy", label: t("desktop.menu.copy"), enabled: p.editFlags.canCopy },
        { role: "paste", label: t("desktop.menu.paste"), enabled: p.editFlags.canPaste },
        { role: "selectAll", label: t("desktop.menu.selectAll"), enabled: p.editFlags.canSelectAll },
      );
    } else if (p.selectionText.trim()) {
      items.push({ role: "copy", label: t("desktop.menu.copy") });
    }

    while (items.length && items[items.length - 1].type === "separator") items.pop();
    if (inspect) {
      // The key is the site's own (`siteShortcut`), shown here, not taken.
      const accelerator = process.platform === "darwin" ? "Alt+Command+I" : "F12";
      items.push({ type: "separator" }, { label: t("desktop.context.inspect"), accelerator, registerAccelerator: false, click: () => inspect(p.x, p.y) });
    }
    // Over the window it was asked in: none found (it is going), none at all.
    const win = menuWindowOf(contents, shell);
    if (items.length && win) Menu.buildFromTemplate(items).popup({ window: win });
  });
}
