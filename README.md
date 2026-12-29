# mafold-desktop

Mafold for macOS and Windows: an Electron shell around the **live** web app.

The window shows `https://mafold.com/app` — the same build every browser gets,
so a `web@` release updates the desktop app too. The shell adds only what a tab
cannot do, and hands it to the page through one object, `window.mafoldHost`:

| capability | what the page gets |
|---|---|
| `badge` | `setUnread()` → dock badge (macOS), taskbar overlay (Windows), the tray's unread list |
| `notify` | `notify()` → an OS notification; a click focuses the window at that conversation |
| `navigate` | `on("navigate")` — `mafold://app#<hash>` links, notification and tray clicks |
| `commands` | `on("command")` — the native menu's shortcuts (⌘N, ⌘K, ⌘L, ⌘,, ⌘⌥↑↓) |
| `oauth-external` | `oauth()` — third-party sign-in in the system browser, back over `mafold://link` |
| `external-links` | `openExternal()` |
| `appearance`, `locale` | the window chrome, tray and menus follow the page's theme and language; the window stands on the app's own ground ([`client-shared/appGround.ts`](../client-shared/appGround.ts)), and the theme is kept so the next launch opens in it |
| `autostart` | open at login |
| `resume` | `on("resume")` — the machine woke up / the screen unlocked |
| `daemon` | `daemon.status / enable / disable`, `on("daemon")` — run bots on this computer: the shell installs mafold-cli to `~/.mafold`, signs it in (a device code the page approves), gets it the connections key and starts its supervisor. Never touches a supervisor registered to another binary (`foreign`) |
| `window-controls` | macOS only. `setWindowControls()`, `windowControl()`, `on("window")` — the window has no title bar; the page draws the close / minimise / zoom lights where mafold-mac drew them (a 58×44 pill at the head of the chat list, mafold-web `WindowLights.tsx`) and the system's own hide while it does. A page that doesn't draw them gets the system's in that same slot (`src/main/chrome.ts`) |
| `wechat-stickers` | macOS and Windows. `wechat.stickers / thumbs / read` — the stickers WeChat keeps on this computer, for Settings ▸ Stickers ▸ Import from WeChat (mafold-web `WeChatImport.tsx`). The shell asks in a window of its own first, once per launch; the page gets made-up ids and pictures, never a path, the account or the key. Read only; WeChat's memory and chats are never touched (`src/main/wechat/`) |
| `site-tabs` | `on("open-link")`, `clearSiteData()`, the `<webview>` tag — a link opens as a tab on the app page: while the page listens, links come to it instead of the system browser; ⌘/Ctrl-click and shift-click always go there |
| `update` | `on("update")`, `update.state / install / check` — the shell's own new version: checking, downloading (percent), ready (stays ready until the restart), error; restart into a ready one; check now (at most once a minute). The state comes again whenever the page starts listening (`src/main/updateState.ts`). A page that listens offers the restart itself: while the window is in front (shown, not minimised, focused) the shell posts no notification, and the tray's / menu's "Restart to Update" reach it as an `ask` (it knows what a restart would cut off); a page that listens to nothing (or no longer — its `off` tells the shell), is on its way out to another document, or stopped answering gets the restart at once. The restart comes back where the person was: the new version opens on the conversation (the garden, the moments) the window showed — the hash the web app writes, never the query, if it is under ten minutes old — in the window's place; and its first run says which version it came from (`updatedFrom`) (`src/main/relaunch.ts`) |

The contract lives once, in [`client-shared/desktopHost.ts`](../client-shared/desktopHost.ts);
this package and mafold-web compile generated copies of it. The page uses the
bridge **by capability** (`host?.caps.includes("notify")`), never by asking
"am I in Electron".

## Layout

```
src/main/      the main process — window, security, bridge, tray, menu, …
  policy.ts      what may be navigated to / opened / granted (pure, unit-tested)
  validate.ts    every bridge payload reduced to a known shape (pure, unit-tested)
  oauth.ts       the table of OAuth states this shell issued (pure, unit-tested)
  updateState.ts the shell's update as the page hears it (pure, unit-tested)
  relaunch.ts    where a restart into a new version comes back to (the hash,
                 read as the web app reads it: client-shared/reloadLanding.ts),
                 and the version it came from (pure + two files in userData,
                 unit-tested)
  cover.ts       开窗先画加载画面:窗口当场出来,上面盖一层只放静止画面的子视图
                 (网页第一帧那一张,client-shared/loadingFrame.ts),网页 DOM 好了
                 再撤、关掉;加载失败转离线页时马上撤;页面提交了迟迟不好,从
                 提交起 20 秒兜底(还没提交就一直盖着)。画什么、什么时候撤在
                 coverPlan.ts(pure, unit-tested)
src/preload/   the page-side half of mafoldHost (bundled into one file)
static/        offline page; strings.json (generated: the desktop.* langpack keys)
resources/     tray and window icons, shipped as real files
build/         app icons, macOS entitlements (app / helpers), the Developer ID profile
test/          unit tests (vitest, plain node)
e2e/           a real Electron window against local fixture origins (Playwright)
```

## Security model

- **One origin.** The main window shows the web origin and nothing else; every
  other http(s) page, however the page gets there, goes to a tab while the page
  takes links and to the system browser otherwise, `<api>/download/*` becomes a
  download, every other scheme is refused. The one thing that shows another
  site is a `<webview>` of the page (below).
- **A site on a tab is a stranger in the page** (`security.ts`, `sites.ts`). Only
  the page, on the web origin, gets a `<webview>`, only in `SITE_PARTITION` and
  only showing the web; attributes count for nothing (`hardenSite`): no preload,
  no bridge, sandboxed, its own cookies, apart from the Mafold sign-in. It can't
  launch another program or get a device, it asks the person for the camera,
  microphone, location and clipboard, and it opens tabs and popups only just
  after the person touched it (Electron has no popup blocker). Going the other
  way, the methods that would let the page read a site or act in it are sealed
  on the guest: a card runs in the page's realm, and a site can be someone's
  signed-in account. Signing out of Mafold clears what sites stored.
- **The bridge exists only on the web origin's top frame.** The preload checks
  the document's origin before exposing anything, and the main process checks
  every message's sender again (`bridge.ts` `fromOurPage`): the main window's
  main frame, on the web origin. Cards (sandboxed srcdoc frames), mini-apps
  (other origins), popups and the offline page get nothing. Nor does the
  loading cover over the window while the page arrives (`cover.ts`): a still
  `data:` page with JavaScript off, no preload, a CSP that lets in only inline
  styles and `data:` images, every navigation and popup refused, outside the
  page's session — closed as soon as the page is there.
- **Everything the page sends is untrusted** — cards run in the page's realm.
  Payloads are validated and clipped; `openExternal` and popups are rate-limited;
  confirmation dialogs use build-time strings only (`Strings.frozen`).
- **OAuth results are accepted only for a state this shell issued**, once, within
  ten minutes. The PKCE verifier never leaves the page.
- **Unpackaged runs never touch the OS**: no `mafold://` registration, no login
  item, no updates, and only they read `MAFOLD_DESKTOP_*` overrides.
- Fuses: no `ELECTRON_RUN_AS_NODE`, no `NODE_OPTIONS`, no inspector, asar-only
  with integrity validation, encrypted cookies.

## Develop

```sh
npm ci
npm test            # unit tests
npm run typecheck
npm run e2e         # needs a display (CI runs it under xvfb)
MAFOLD_DESKTOP_WEB=http://localhost:3000 MAFOLD_DESKTOP_API=http://localhost:4000 npm start
```

The `desktop tests` workflow runs typecheck, unit tests and the e2e suite on
every push that touches this package, the contract, or the language packs.

## Release

`desktop@X.Y.Z` (= `package.json` version) on main → `release-desktop.yml`
mirrors this directory, with the generated contract and strings, to the public
repo `mafold-lab/mafold-desktop` and tags `vX.Y.Z` → that repo's
`.github/workflows/release.yml` (this tree's copy is the source) builds on free
runners:

- **macOS**: dmg + zip, arm64 and x64 in one run, Developer ID + notarized.
  The app (not its helpers) claims the passkey keychain group
  `UGZPUZZYDD.com.mafold.desktop.webauthn` (`src/main/webauthn.ts`), a
  restricted entitlement authorised by `build/Mafold_Desktop_DeveloperID.provisionprofile`
  (App Store Connect profile "Mafold Desktop Developer ID", MAC_APP_DIRECT,
  bundle id `com.mafold.desktop`). The profile names the signing certificate
  (serial `1E54ECA2B6577088`, expires 2027-02-01): a new certificate needs a new
  profile, or macOS refuses to launch the build — the release job checks that
  the app starts.
- **Windows**: per-user NSIS installer, x64, not code-signed.
- Uploads to `cdn.mafold.com/desktop/stable/` on the nightly lane (below) and a
  GitHub prerelease there.

The driver agents' computer runs work through (Cua Driver, MIT) is pinned in
`cua.lock.json` and fetched by `scripts/fetch-cua.mjs` (macOS). A local build
without it has no computer runs, and nothing else changes.

It is our own build: upstream's release plus the patches in `cua/`, made in the
public repo by `.github/workflows/cua-driver.yml` when a `cua-driver-v*` tag is
pushed there. A new patch: `git diff` against the release named in that file,
into `cua/`, a `cua-build/<name>` branch to build and check it, then the tag, then
its two sha256 into `cua.lock.json`. It ships with the next `desktop@`, not with
a `desktop.js@`.

The bundled mafold-cli is pinned in `cli.lock.json` (version + sha256 per
target) and fetched by `scripts/fetch-cli.mjs`; the build refuses a cli that
cannot answer `mafold status --json`. Moving to a newer cli is a one-line change
to that file after a `cli@` release.

### Nightly and stable

Every release lands on **nightly** first: the computers signed in as an account
with the `nightlyUpdates` flag. **Stable** — everyone else's updates and the
`/download` page — moves when somebody promotes the build at dash.mafold.app ▸
Releases, to the very files nightly ran. An older build is a rollback there:
it stops a build reaching more computers, and never downgrades one.

- The two lanes share one folder, told apart by electron-updater's channel
  files: stable reads `latest-mac.yml` / `latest.yml`, nightly `beta-mac.yml` /
  `beta.yml`. A release writes nightly's and its own copy in `builds/<X.Y.Z>/`
  (`scripts/r2-publish.sh`); a promote copies from there
  (`mafold-api/src/desktop_lanes.rs` in the monorepo).
- The page says which lane the account is on (`update.setLane`, cap
  `update-lane`); the shell keeps it in its data directory
  (`src/main/updateChannel.ts`) and the log says `updates: the nightly lane` at
  launch. There is no setting for it.
- Leaving nightly keeps the version the computer has until stable passes it.
- `test/r2Publish.spec.ts` runs the publish script and holds it to touching
  nothing stable reads; `e2e/updateLane.spec.ts` runs a real shell on each lane
  against the same cut.

**A trial build** for nightly alone, by hand only (the release train refuses
one): `package.json` → `X.Y.Z-beta.N`, where `X.Y.Z` is the next version, newer
than the latest `desktop@X.Y.Z` out (`release-desktop.yml` refuses any other);
merge; push the tag `desktop@X.Y.Z-beta.N` on that commit. It is not kept, so it
can't be promoted: ship it as `X.Y.Z` when it is good.

### JavaScript only: `desktop.js@<n>`

Most changes here touch only `src/main` and `src/preload`. Those can go out
without a new app: push `desktop.js@<n>` on main (n = the last one + 1) and
`release-desktop-js.yml` builds, signs and publishes one 0.6 MB file; nightly
apps fetch it within the hour and run it from their next start, as `0.1.47.<n>`.
It is `app.js@`'s road ([`.docs/rn-ota-v1.md`](../.docs/rn-ota-v1.md)) with the
desktop as a third platform: the same api, lanes, promote, signature and key.

- `src/loader` is what the app starts with. It runs the newest revision that is
  signed, fits this binary and has not failed; else the JavaScript in the app. It
  checks the signature at every start, not only on download.
- A revision that throws at start, or isn't up within a minute, is dropped at
  once and Mafold starts again on the one before; so is one that dies twice
  within ten seconds of starting.
- `js-abi.json` says which binaries can run which revisions. Change native code,
  the loader, the packaging or Electron, and `test/loader.spec.ts` goes red until
  you have run `node scripts/js-abi.mjs --write` — adding 1 to `abi` first if an
  app already installed could not run the new JavaScript. That change needs
  `desktop@X.Y.Z`.
- Not in it: the bundled cli (it updates itself), the icons, native code.
