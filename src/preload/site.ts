// The sites' own preload (cap `site-signin`, main/siteSignIn.ts): put on the
// sites' sessions, not on the page's, so it runs at the top of every site
// tab's documents before the site's scripts, in a world of its own. It asks
// the shell once, synchronously, what this document is lent; the shell answers
// only a mafold.com document of a session that lends, and this writes it into
// the document's own storage (client-shared/browserSignIn.ts `applyLend`).
// Everything else gets nothing, and nothing here is reachable from the site.
// The sign-in forms' passwords (cap `site-logins`) are loginForms.ts's.

import { ipcRenderer } from "electron";

import { applyLend, PLACE_KEY, type Lend } from "../shared/browserSignIn.generated";
import { keepKeyboard } from "./keyboard";
import { watchLogins } from "./loginForms";
import { IPC, type PlaceSession } from "../shared/desktopHost.generated";

try {
  const said = ipcRenderer.sendSync(IPC.siteSignInTake) as { lend?: Lend | null; place?: PlaceSession } | null;
  // An agent's tab on a `mafold://` file or app: for this page alone.
  if (said?.place) window.sessionStorage.setItem(PLACE_KEY, JSON.stringify(said.place));
  if (said?.lend !== undefined) {
    applyLend(
      {
        get: (k) => window.localStorage.getItem(k),
        set: (k, v) => window.localStorage.setItem(k, v),
        remove: (k) => window.localStorage.removeItem(k),
      },
      said.lend,
    );
  }
} catch {
  // No storage (a sandboxed frame, an opaque origin): nothing to sign in.
}

// Said to a run about to press elsewhere: a word is being composed here.
keepKeyboard();

try {
  watchLogins(ipcRenderer);
} catch {
  // The page goes on without its passwords.
}
