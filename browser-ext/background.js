// Mafold Browser Import — service worker.
//
// On Windows no other app can read Chrome's cookie file: Chrome ties its key to
// itself (App-Bound Encryption). So the Mafold app asks Chrome, through this
// extension. The asking and the sharing happen on a page the person sees
// (import.html), which the app opens in the Chrome profile they picked.
//
// This worker does the rest, and only after they pressed Share: it keeps
// Mafold in step with those sites, one way, as the app does by itself on a Mac.
// A change to a cookie marks it; at most once a minute what is shared is
// handed over again. It reads nothing that wasn't shared, never touches a page,
// and never talks to the network.

import { PROTOCOL, cleanSites, under } from "./pack.js";
import { allowed, handOver, open, setShared, shared } from "./link.js";

const SYNC = "sync";
/** Minutes: after a change, and when Mafold wasn't there to take it. */
const SOON = 1;
const LATER = 5;

chrome.runtime.onInstalled.addListener(({ reason }) => {
  // The app may be waiting for this: it opens the page in the right profile.
  if (reason === "install") void open({ why: "installed" }).then((line) => line.close());
});

chrome.cookies.onChanged.addListener(({ cookie }) => void changed(cookie.domain));
chrome.runtime.onStartup.addListener(() => void changed(null));

/** `domain` null: whatever happened while the worker wasn't there. */
async function changed(domain) {
  const share = await shared();
  if (!share || (domain !== null && share.sites !== null && !share.sites.some((s) => under(domain, s)))) return;
  if (!(await chrome.alarms.get(SYNC))) await chrome.alarms.create(SYNC, { delayInMinutes: SOON });
}

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === SYNC) void sync();
});

async function sync() {
  const share = await shared();
  if (!share) return;
  const line = await open({ why: "sync" });
  try {
    const a = line.answer;
    if (!a) {
      await chrome.alarms.create(SYNC, { delayInMinutes: LATER });
      return;
    }
    if (a.type === "stop") {
      await setShared(null);
      return;
    }
    if (a.type !== "follow" || a.v !== PROTOCOL) return;
    const sites = cleanSites(a.sites);
    // Taken back in Chrome: an empty hand-over would read as signed out everywhere.
    if (!(await allowed(sites))) return;
    await handOver(line, sites);
    await setShared({ sites });
  } finally {
    line.close();
  }
}
