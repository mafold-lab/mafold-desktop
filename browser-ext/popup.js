// The toolbar button: what is shared, and Stop.

import { patternsFor } from "./pack.js";
import { setShared, shared } from "./link.js";
import { say } from "./words.js";

const state = document.getElementById("state");
const stop = document.getElementById("stop");

async function draw() {
  const share = await shared();
  state.textContent = !share ? say("popup.off") : share.sites === null ? say("popup.all") : say("popup.some", share.sites.length);
  stop.hidden = !share;
}

stop.textContent = say("popup.stop");
stop.onclick = async () => {
  const share = await shared();
  await setShared(null);
  if (share) await chrome.permissions.remove({ origins: patternsFor(share.sites) }).catch(() => {});
  await draw();
};
void draw();
