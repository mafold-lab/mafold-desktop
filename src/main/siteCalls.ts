// The site tabs that may be in a call: the ones whose page was given the
// microphone or the camera. They don't rest behind another tab (siteRest.ts).

import type { WebContents } from "electron";

/** Tabs whose page was given the microphone or the camera. */
const inCall = new WeakSet<WebContents>();

/** The person let the page in this tab use the microphone or the camera
 *  (sites.ts): it may be in a call until it goes to another page. */
export function gaveMedia(c: WebContents): void {
  if (c.isDestroyed() || inCall.has(c)) return;
  inCall.add(c);
  const left = () => {
    inCall.delete(c);
    c.removeListener("did-navigate", left);
  };
  c.on("did-navigate", left);
}

export const mayBeCall = (c: WebContents): boolean => inCall.has(c);
