// The two settings macOS keeps for the person before one app may work
// another's windows: Accessibility (to click and type) and Screen Recording
// (to see). Both are Mafold's: the driver is this app's child, and macOS asks
// about the app.
//
// Whether they are on is asked of a driver started for the question: macOS
// tells a program what was allowed when it started, and goes on telling it so.

import { desktopCapturer, shell as electronShell, systemPreferences } from "electron";

import type { ComputerGrants } from "../../shared/desktopHost.generated";
import { log } from "../log";
import type { Driver } from "./driver";

export type Grants = ComputerGrants;

/** What the driver says of them. A system that has no such setting says
 *  nothing, and needs none. */
export async function grantsOf(driver: Driver): Promise<Grants> {
  const { data } = await driver.call("check_permissions");
  return { accessibility: data.accessibility !== false, screen: data.screen_recording !== false };
}

const PANE = "x-apple.systempreferences:com.apple.preference.security?Privacy_";

/** Have macOS list Mafold under the setting, and open it there. */
export async function openGrant(which: keyof Grants): Promise<void> {
  if (process.platform !== "darwin") return;
  try {
    if (which === "accessibility") systemPreferences.isTrustedAccessibilityClient(true);
    // Asking for a picture is what puts an app in the list.
    else await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } });
  } catch (err) {
    log("computer access not asked:", String(err));
  }
  await electronShell.openExternal(`${PANE}${which === "accessibility" ? "Accessibility" : "ScreenCapture"}`).catch((err: unknown) => log("settings not opened:", String(err)));
}
