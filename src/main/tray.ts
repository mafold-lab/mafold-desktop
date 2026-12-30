// The tray (Windows) / menu-bar item (macOS): what is unread, and a way back in
// — the same job mafold-mac's status item did. The dock / taskbar badge is
// drawn here too, from the same summary.

import { app, Menu, nativeImage, nativeTheme, screen, Tray, type MenuItemConstructorOptions } from "electron";

import { resourcePath } from "./paths";
import { badgeSize, badgeText, encodePng, renderBadge } from "./png";
import { fmtGrouped } from "../shared/units.generated";
import type { Shell } from "./shell";
import { restartToUpdate } from "./updater";
import { taskbarBadge } from "./windowCorners";

let tray: Tray | null = null;
let lastLabels: string[] = [];
let lastMenu: Menu | null = null;
// What was last handed to the system, so a refresh only touches what changed:
// every setter here makes AppKit / the taskbar redraw, unchanged or not.
const drawn = { menu: "", title: "", tooltip: "", badge: "" };

export function createTray(shell: Shell, os: "macos" | "windows" | "linux"): Tray {
  const icon =
    os === "macos"
      ? (() => {
          const img = nativeImage.createFromPath(resourcePath("trayTemplate.png"));
          img.setTemplateImage(true);
          return img;
        })()
      : nativeImage.createFromPath(resourcePath("tray-win.png"));
  tray = new Tray(icon);
  tray.setToolTip("Mafold");
  // On Windows a left click is "open the app"; the menu is the right click.
  if (os !== "macos") tray.on("click", () => shell.showWindow());
  refreshTray(shell, os);
  if (os === "windows") {
    const redraw = () => refreshTray(shell, os);
    screen.on("display-metrics-changed", redraw);
    nativeTheme.on("updated", redraw);
  }
  return tray;
}

export function refreshTray(shell: Shell, os: "macos" | "windows" | "linux"): void {
  const { total, top } = shell.unread;
  const t = (k: string, v?: Record<string, string | number>) => shell.strings.t(k, v);

  // Agents at work on screens of their own (computerRuns/): said here, as
  // nothing of it is on the person's. And the apps they may use: one unticked
  // is asked for again.
  const runs = shell.computerRuns?.tray() ?? [];
  const allowed = shell.computerRuns?.allowedApps();
  const menuKey = JSON.stringify([runs.map((r) => r.says), allowed?.apps.map((a) => a.label), top, shell.updateReady, shell.strings.language]);
  if (tray && menuKey !== drawn.menu) {
    drawn.menu = menuKey;
    const rows: MenuItemConstructorOptions[] = top.length
      ? top.map((u) => ({
          label: `${u.title}${u.count > 1 ? `  (${u.count})` : ""}`,
          sublabel: u.preview || undefined,
          click: () => {
            shell.showWindow();
            shell.emit("navigate", `#${u.convId}`);
          },
        }))
      : [{ label: t("desktop.tray.noUnread"), enabled: false }];
    const menu: MenuItemConstructorOptions[] = [
      ...runs.flatMap((run) => [{ label: run.says, enabled: false }, { label: run.take, click: () => run.press("take") }, { label: run.stop, click: () => run.press("stop") }, { type: "separator" as const }]),
      ...rows,
      { type: "separator" },
      { label: t("desktop.tray.open"), click: () => shell.showWindow() },
      ...(allowed?.apps.length ? [{ label: allowed.title, submenu: allowed.apps.map((a) => ({ label: a.label, type: "checkbox" as const, checked: true, click: a.forget })) }] : []),
      ...(shell.updateReady ? [{ label: t("desktop.update.restart"), click: () => restartToUpdate() }] : []),
      { type: "separator" },
      { label: t("desktop.tray.quit"), click: () => app.quit() },
    ];
    lastLabels = menu.filter((m) => m.type !== "separator").map((m) => String(m.label ?? ""));
    tray.setContextMenu((lastMenu = Menu.buildFromTemplate(menu)));
  }
  if (tray) {
    const tooltip = total > 0 ? `Mafold — ${t("desktop.tray.unread", { count: fmtGrouped(total) })}` : "Mafold";
    if (tooltip !== drawn.tooltip) tray.setToolTip((drawn.tooltip = tooltip));
    const count = total > 0 ? (total > 99 ? "99+" : String(total)) : "";
    const title = [...runs.map((r) => r.title), count].filter(Boolean).join("  ");
    if (os === "macos" && title !== drawn.title) tray.setTitle((drawn.title = title));
  }

  // The badge on the app icon. On Windows it is drawn for the screen's scale
  // and ringed in the taskbar's colour, so either changing redraws it.
  const size = os === "windows" ? badgeSize(screen.getPrimaryDisplay().scaleFactor) : 0;
  const dark = os === "windows" && nativeTheme.shouldUseDarkColorsForSystemIntegratedUI;
  const badge = `${total}:${size}:${dark}`;
  if (badge === drawn.badge) return;
  if (os === "windows") {
    const w = shell.window;
    // No window yet: nothing to draw on, so leave it for the next refresh.
    if (w && !w.isDestroyed()) {
      drawn.badge = badge;
      const text = badgeText(total);
      if (!text) w.setOverlayIcon(null, "");
      else {
        const px = renderBadge(text, size, dark ? [0x20, 0x20, 0x20] : [0xf3, 0xf3, 0xf3]);
        const says = t("desktop.tray.unread", { count: fmtGrouped(total) });
        // Electron's own shrinks it to 16×16 first, whatever the screen's scale.
        if (!taskbarBadge(w, px, size, says)) w.setOverlayIcon(nativeImage.createFromBuffer(encodePng(size, size, px)), says);
      }
    }
  } else {
    drawn.badge = badge;
    app.setBadgeCount(Math.max(0, Math.min(total, 9999)));
  }
}

/** The tray menu's labels as last built, for tests. */
export const trayLabels = (): string[] => [...lastLabels];

/** A press on one of them, for tests. */
export function trayPress(label: string): boolean {
  const item = lastMenu?.items.flatMap((i) => [i, ...(i.submenu?.items ?? [])]).find((i) => i.label === label && i.enabled);
  item?.click();
  return !!item;
}
