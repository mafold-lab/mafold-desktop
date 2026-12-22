// What the window's lights do, whoever drew them: the page (bridge.ts
// `windowControl`) or, on Windows, the shell (shellLights.ts).

import { screen, type BaseWindow } from "electron";

import { arrangedBounds } from "./chrome";
import type { WindowAction } from "../shared/desktopHost.generated";

export function actOnWindow(w: BaseWindow, a: WindowAction): void {
  if (w.isDestroyed()) return;
  // close hides the main window (window.ts), like the system's own button,
  // and closes a conversation's own. zoom = fill the screen and back (the page
  // sends it for ⌥-click, as macOS does; on Windows it is the green light);
  // fullscreen = the green light's plain click on macOS.
  if (a === "close") w.close();
  else if (a === "minimize") w.minimize();
  else if (a === "zoom") {
    // Windows' full screen keeps the page's lights: the green one leaves it.
    if (w.isFullScreen()) w.setFullScreen(false);
    else if (w.isMaximized()) w.unmaximize();
    else w.maximize();
  } else if (a === "fullscreen") w.setFullScreen(!w.isFullScreen());
  else {
    // The move-and-resize menu: out of full screen / zoom first, so the
    // window lands where asked instead of springing back on the next toggle.
    if (w.isFullScreen()) return;
    if (w.isMaximized()) w.unmaximize();
    const area = screen.getDisplayMatching(w.getBounds()).workArea;
    w.setBounds(arrangedBounds(a, area, w.getBounds()), true);
  }
}
