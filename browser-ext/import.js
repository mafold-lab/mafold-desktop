// The page the Mafold app opens in the Chrome profile the person picked
// (`import.html#<nonce>`): what it asks for, Share, and Chrome's own question.

import { PROTOCOL, cleanSites, patternsFor } from "./pack.js";
import { handOver, open, setShared } from "./link.js";
import { say } from "./words.js";

const $ = (id) => document.getElementById(id);

function show(title, body, sites) {
  $("title").textContent = title;
  $("body").textContent = body;
  $("sites").hidden = !sites?.length;
  $("sites").replaceChildren(...(sites ?? []).map((s) => Object.assign(document.createElement("li"), { textContent: s })));
  $("buttons").hidden = true;
}

const line = await open({ why: "page", nonce: location.hash.slice(1) });
const offer = line.answer;
if (!offer) show(say("gone"), say("gone.body"));
else if (offer.type !== "offer" || offer.v !== PROTOCOL) show(say("none"), say("none.body"));
else {
  const sites = cleanSites(offer.sites);
  show(say(sites ? "ask.some" : "ask.all"), say("ask.body"), sites);
  $("share").textContent = say("share");
  $("no").textContent = say("no");
  $("buttons").hidden = false;

  $("no").onclick = () => {
    line.send({ type: "no" });
    show(say("refused"), say("close"));
  };
  $("share").onclick = async () => {
    // First thing in the press: Chrome only asks on one.
    const granted = chrome.permissions.request({ origins: patternsFor(sites) }).catch(() => false);
    $("share").disabled = true;
    if (!(await granted)) {
      $("share").disabled = false;
      return;
    }
    show(say("working"), "");
    const word = await handOver(line, sites);
    if (word?.type === "ok") {
      await setShared({ sites: cleanSites(word.sites) });
      show(say("done"), say("done.body"));
    } else show(say("failed"), say("none.body"));
    line.close();
  };
  // The app gave up waiting, or was closed.
  void line.closed.then(() => {
    if (!$("buttons").hidden) show(say("none"), say("none.body"));
  });
}
