// The shell's own two windows for a computer run (their documents:
// pages.ts): the bar at the top of the screen, over every app and on every
// desktop, never taking the keyboard from the app the person is in; and the
// panel for the two macOS settings.

import { app, BrowserWindow, screen, type BrowserWindowConstructorOptions } from "electron";

import { log } from "../log";
import { ACCESS_SIZE, accessPage, BAR_HEIGHT, BAR_MARGIN, BAR_MAX, barPage, carePage, readComputerAct, type AccessState, type BarState, type CareState, type ComputerAct } from "./pages";

/** A window of the shell's own: its document runs no script (its policy), its
 *  presses are navigations heard here, and it goes nowhere else. */
function ownWindow(o: BrowserWindowConstructorOptions, act: (a: ComputerAct) => void): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    ...o,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webSecurity: true, spellcheck: false, partition: "mafold-computer-bar" },
  });
  const c = win.webContents;
  c.on("will-navigate", (e) => {
    e.preventDefault();
    const a = readComputerAct(e.url);
    if (a) act(a);
  });
  c.setWindowOpenHandler(() => ({ action: "deny" }));
  return win;
}

/** Mafold in front on the person's desktop, in a window nobody sees: when an
 *  agent takes the app they are in and they have no other open, something has to
 *  be, or their keys go to that one.
 *  Gone once they are in another. */
export function standIn(): void {
  const win = new BrowserWindow({ width: 1, height: 1, x: 0, y: 0, show: false, frame: false, transparent: true, hasShadow: false, resizable: false, skipTaskbar: true, webPreferences: { sandbox: true } });
  win.once("blur", () => !win.isDestroyed() && win.destroy());
  win.show();
  app.focus({ steal: true });
}

/** One document after another in one window, the last one winning. */
class Shown {
  protected win: BrowserWindow | null = null;
  private wanted = "";
  private turn: Promise<void> = Promise.resolve();

  constructor(
    private readonly make: () => BrowserWindow,
    private readonly drawn: (win: BrowserWindow) => Promise<void> | void,
  ) {}

  draw(url: string): void {
    if (url === this.wanted) return;
    this.wanted = url;
    this.turn = this.turn
      .then(async () => {
        if (this.wanted !== url) return;
        const win = (this.win ??= this.make());
        await win.webContents.loadURL(url);
        if (this.wanted === url && !win.isDestroyed()) await this.drawn(win);
      })
      .catch((err: unknown) => {
        if (this.wanted === url) log("computer window not drawn:", String(err).slice(0, 200));
      });
  }

  close(): void {
    this.wanted = "";
    const win = this.win;
    this.win = null;
    if (win && !win.isDestroyed()) win.destroy();
  }
}

/** The bar (ops 12-24: at the top of the screen, in sight even when the
 *  agent's window is covered), as wide as its words; and in its place the
 *  question before a press that sends, pays or deletes. */
export class Bar {
  private readonly shown: Shown;
  /** The monitor it is on; null: the main one. */
  display: number | null = null;

  constructor(act: (a: ComputerAct) => void) {
    this.shown = new Shown(
      () => {
        const win = ownWindow(
          {
            width: 320,
            height: BAR_HEIGHT + 2 * BAR_MARGIN,
            frame: false,
            transparent: true,
            backgroundColor: "#00000000",
            hasShadow: false,
            movable: false,
            focusable: false,
            acceptFirstMouse: true,
            // Over the other apps' windows without coming to the front.
            ...(process.platform === "darwin" ? { type: "panel", hiddenInMissionControl: true } : {}),
          },
          act,
        );
        win.setAlwaysOnTop(true, "screen-saver");
        // On every desktop, over a full-screen app too; the Dock keeps its icon.
        win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
        return win;
      },
      async (win) => {
        const [wide, tall] = (await win.webContents.executeJavaScript("(async () => { await Promise.all([...document.images].map((i) => i.src.startsWith('data:') && i.decode().catch(() => {}))); const r = document.getElementById('b').getBoundingClientRect(); return [r.width, r.height]; })()")) as [number, number];
        if (win.isDestroyed()) return;
        const area = (screen.getAllDisplays().find((d) => d.id === this.display) ?? screen.getPrimaryDisplay()).workArea;
        const width = Math.min(BAR_MAX, Math.max(160, Math.ceil(wide) + 2 * BAR_MARGIN || 0));
        const height = Math.min(area.height, (Math.ceil(tall) || BAR_HEIGHT) + 2 * BAR_MARGIN);
        win.setBounds({ x: Math.round(area.x + (area.width - width) / 2), y: area.y + 8 - BAR_MARGIN, width, height });
        if (!win.isVisible()) win.showInactive();
      },
    );
  }

  show(state: BarState): void {
    this.shown.draw(barPage(state));
  }

  ask(state: CareState): void {
    this.shown.draw(carePage(state));
  }

  close(): void {
    this.shown.close();
  }
}

/** The panel for the two macOS settings. Closing it is Cancel. */
export class AccessPanel {
  private readonly shown: Shown;

  constructor(act: (a: ComputerAct) => void) {
    this.shown = new Shown(
      () => {
        const win = ownWindow({ ...ACCESS_SIZE, useContentSize: true, title: "Mafold", alwaysOnTop: true, skipTaskbar: false, center: true }, act);
        win.setMenuBarVisibility(false);
        win.on("close", () => act("cancel"));
        return win;
      },
      (win) => {
        // Over the app the person is in, whose keys stay theirs.
        if (!win.isVisible()) win.showInactive();
      },
    );
  }

  show(state: AccessState): void {
    this.shown.draw(accessPage(state));
  }

  close(): void {
    this.shown.close();
  }
}
