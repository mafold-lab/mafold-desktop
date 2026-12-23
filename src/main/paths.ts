// Where bundled files are. `static/` (the offline page, the strings snapshot)
// goes with this JavaScript, beside `dist/`: inside the app archive, or in the
// folder of the `desktop.js@` revision running (src/loader). Our native code is
// always the binary's; `resources/` (icons) is shipped beside it as
// real files (electron-builder `extraResources`), because Windows notifications
// and the tray read icons from a path the OS can open — not one inside app.asar.

import { join } from "node:path";
import { app } from "electron";

export const staticPath = (...p: string[]): string => join(__dirname, "..", "..", "static", ...p);

/** native/, built: in every binary, never in a `desktop.js@` revision. */
export const nativePath = (name: string): string => join(app.getAppPath(), "dist", "native", name);

export const resourcePath = (...p: string[]): string =>
  app.isPackaged ? join(process.resourcesPath, "resources", ...p) : join(app.getAppPath(), "resources", ...p);
