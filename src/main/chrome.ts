// The window's own chrome on macOS and Windows: no title bar, and the close / minimise /
// zoom lights drawn by the page where mafold-mac drew them — a 72×44 frosted
// pill, 10pt from the top, three 12pt dots 6pt apart, 12pt in from its sides
// (ops 12-23; mafold-mac's pill was 58 wide). The rest is mafold-mac's
// (ConversationListViewController TrafficLightButton, Theme.pillTopHeight),
// which the owner tuned by hand.
// The page draws them (mafold-web components/WindowControls.tsx); the shell
// hides the system's own while it does.
//
// When the page does NOT draw them — the offline page, a page that has not
// loaded yet — the system's lights come back, placed in that same pill slot,
// so the window can always be closed and never looks broken. Windows has no
// system lights to bring back in a window without its title bar, so there the
// shell draws the same three itself (shellLights.ts; ops 12-21 「Windows端可以
// 不显示那个顶上的那一条bar 而是画trafficlight」).
//
// Windows' main window has moved on (ops 12-23): the shell draws it a title bar
// of its own, with Windows' three buttons, above the page in every layout
// (windowsBar.ts). The lights are left to a conversation's own window and the
// Desk's there.
//
// Below the web's desktop breakpoint there is no chat-list header for the pill
// to sit in. There the shell draws a title bar of its own above the page —
// the system's lights and the window's title, like the system's own bar
// (frame.ts) — and the page, a bar shorter, draws no lights at all. The
// page says which layout it is in (`window-titlebar`): its breakpoint is in
// CSS px, which page zoom moves away from the window's width.

import { HOST_CAPS, WINDOW_CORNER, type HostCap, type WindowCorners } from "../shared/desktopHost.generated";

export type Os = "macos" | "windows" | "linux";

/** The pill slot, in CSS px from the window's top-left (the chat list's header
 *  row: 10 top, 12 left — the web's floating-pill inset). */
export const TRAFFIC_PILL = { top: 10, left: 12, width: 72, height: 44 } as const;
/** The three dots, where the shell draws them itself: the page's (WindowLights.tsx). */
export const LIGHT = { size: 12, gap: 6 } as const;

/** The system's own three, end to end: 14 each and 9 apart on macOS 26. */
export const NATIVE_LIGHTS_W = 60;
/** Where Electron puts the system's close button (its frame's top-left) when
 *  the page is not drawing the lights: the system's three, centred in the slot. */
export const NATIVE_TRAFFIC_POSITION = { x: TRAFFIC_PILL.left + (TRAFFIC_PILL.width - NATIVE_LIGHTS_W) / 2, y: TRAFFIC_PILL.top + TRAFFIC_PILL.height / 2 - 8 } as const;

/** The shell's title bar in the phone layout, as tall as the system's (macOS
 *  26: 31pt and a 1pt line under it), with the system's lights where the
 *  system puts them in its own (their frame's top-left; ~16pt buttons). */
export const TITLE_BAR = { height: 32, lights: { x: 8, y: 8 } } as const;

/** The windows of this OS have no title bar of the system's: the page draws the
 *  lights, and the shell's bar takes over from them in the phone layout (macOS). */
export const ownChrome = (os: Os): boolean => os === "macos" || os === "windows";
const OWN_CHROME: readonly HostCap[] = ["window-controls", "window-titlebar"];

/** What this shell offers on this OS. The green light's arranging and the
 *  window's own corners are a macOS thing (on Windows it maximizes and
 *  restores, and the shell rounds the window by itself, windowCorners.ts), and so are the share extension and bringing in the
 *  logins of the Mac's Chrome and Safari (browserProfiles/: the Keychain, and
 *  where those browsers keep their files there). */
const MAC_ONLY: readonly HostCap[] = ["window-arrange", "window-corners", "window-corner-now", "share-inbox", "browser-profiles", "site-profiles"];
/** The kept passwords (siteLogins/): the Mac first (ops 12-22). Linux, where
 *  the shell isn't released, has them for the e2e suite. */
const NOT_WINDOWS: readonly HostCap[] = ["site-logins"];
export const capsFor = (os: Os): HostCap[] => HOST_CAPS.filter((c) => (!NOT_WINDOWS.includes(c) || os !== "windows") && (!MAC_ONLY.includes(c) || os === "macos") && (!OWN_CHROME.includes(c) || ownChrome(os)));

/** What the main window's page is told. On Windows the shell draws that window's
 *  title bar itself, buttons and all, in every layout (windowsBar.ts, ops
 *  12-23), so its page has no lights to draw; the other windows' still do. */
export const mainCapsFor = (os: Os): HostCap[] => capsFor(os).filter((c) => os !== "windows" || !OWN_CHROME.includes(c));

export interface Point {
  x: number;
  y: number;
}

/** The window's frame on macOS and Windows: whether the shell's title bar shows, where the
 *  page sits under it, where the system's lights go, and how round the corners
 *  are drawn. The bar shows in the phone layout out of full screen (full screen
 *  has a bar of its own, on hover). Corners follow the chat list (`corners`:
 *  windowCorners.ts), so only in the wide layout: 0 leaves the system's, which
 *  mask a see-through window as they do any other, and full screen has none.
 *  `asked`: the corners the page asks for now (`window-corner-now`: the window
 *  in its tabs is the list's on the left and Dia's 10 on the right, ops 12-21),
 *  over the list's, where there is one. `head`: how much of Windows' title bar
 *  (windowsBar.ts) shows above the page: there the corners are the same in every
 *  layout, there being no system's to leave them to. */
export function framePlan(
  at: { layout: "phone" | "wide"; fullscreen: boolean; corners?: boolean; asked?: number | WindowCorners | null; head?: number },
  size: { width: number; height: number },
): { bar: boolean; page: Rect; lights: Point; corner: number | WindowCorners } {
  const bar = at.head === undefined && at.layout === "phone" && !at.fullscreen;
  const top = bar ? TITLE_BAR.height : (at.head ?? 0);
  return {
    bar,
    page: { x: 0, y: top, width: size.width, height: Math.max(0, size.height - top) },
    lights: bar ? { ...TITLE_BAR.lights } : { ...NATIVE_TRAFFIC_POSITION },
    corner: !at.corners || at.fullscreen ? 0 : at.layout === "wide" || at.head !== undefined ? (at.asked ?? WINDOW_CORNER) : 0,
  };
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where the green light's move-and-resize menu puts the window, inside the
 *  work area of the display it is on (macOS's Window ▸ Move & Resize). Halves
 *  split the width; an odd pixel goes to the right half so the two meet. */
export function arrangedBounds(action: "fill" | "center" | "tile-left" | "tile-right", area: Rect, current: Rect): Rect {
  const half = Math.floor(area.width / 2);
  switch (action) {
    case "fill":
      return { ...area };
    case "tile-left":
      return { x: area.x, y: area.y, width: half, height: area.height };
    case "tile-right":
      return { x: area.x + half, y: area.y, width: area.width - half, height: area.height };
    case "center": {
      const width = Math.min(current.width, area.width);
      const height = Math.min(current.height, area.height);
      return {
        x: area.x + Math.round((area.width - width) / 2),
        y: area.y + Math.round((area.height - height) / 2),
        width,
        height,
      };
    }
  }
}
