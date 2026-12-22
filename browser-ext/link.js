// The line to the Mafold app on this computer: Chrome starts the program the
// app put there (`com.mafold.import`), and it passes each message on. No
// network, no port.

import { PROTOCOL, cookiesOf, patternsFor, toWireCookie } from "./pack.js";

const HOST = "com.mafold.import";

/** This copy of the extension, by a name of its own: how the app knows which
 *  Chrome profile it is in, once the page the app opened there has said so. */
export async function installId() {
  const got = await chrome.storage.local.get("install");
  if (typeof got.install === "string") return got.install;
  const install = crypto.randomUUID();
  await chrome.storage.local.set({ install });
  return install;
}

/** What is shared: absent = nothing; `sites` null = every site. */
export async function shared() {
  return (await chrome.storage.local.get("share")).share ?? null;
}

export async function setShared(share) {
  if (share) await chrome.storage.local.set({ share });
  else await chrome.storage.local.remove("share");
}

/** Say hello, and get the app's answer. `next` is the app's next message, or
 *  null once the line is gone (Mafold isn't open, or isn't there). */
export async function open(hello) {
  const port = chrome.runtime.connectNative(HOST);
  const got = [];
  const waiting = [];
  let gone = false;
  let over;
  const closed = new Promise((r) => (over = r));
  port.onMessage.addListener((m) => {
    const w = waiting.shift();
    if (w) w(m);
    else got.push(m);
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    gone = true;
    for (const w of waiting.splice(0)) w(null);
    over();
  });
  const next = () => (got.length ? Promise.resolve(got.shift()) : gone ? Promise.resolve(null) : new Promise((r) => waiting.push(r)));
  const send = (m) => {
    if (!gone) port.postMessage(m);
  };
  send({ type: "hello", v: PROTOCOL, version: chrome.runtime.getManifest().version, install: await installId(), ...hello });
  return { answer: await next(), next, closed, send, close: () => port.disconnect() };
}

export const allowed = (sites) => chrome.permissions.contains({ origins: patternsFor(sites) });

/** Hand over the cookies of `sites` as they are now; the app's word on it. */
export async function handOver(line, sites) {
  const all = await chrome.cookies.getAll({});
  line.send({ type: "cookies", cookies: cookiesOf(all, sites).map(toWireCookie) });
  return line.next();
}
