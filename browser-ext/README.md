# Mafold Browser Import (Chrome extension)

Hands Chrome's sign-ins to the Mafold **desktop app** on the same computer, on
**Windows**, where the app can't read Chrome's cookies itself: Chrome ties the
key of its cookie file to itself
([app-bound encryption](https://security.googleblog.com/2024/07/improving-security-of-chrome-cookies-on.html)),
so the supported way to read them is to ask Chrome, through an extension. On a
Mac the app reads Chrome and Safari itself and this isn't used.

Only **cookies** cross over, not `localStorage`, so a site that keeps its login
there still asks once inside Mafold. So may a site that ties its session to the
browser it was made in (device-bound sessions; Google does on Windows).

## How it works

```
Mafold app ◄─ named pipe ─► mafold-import-host.exe ◄─ native messaging ─► this extension ─► chrome.cookies
```

1. In the app: **Settings ▸ Connections ▸ Browsers**, a Chrome profile, every
   site or some of them.
2. The app opens `import.html#<nonce>` in that Chrome profile. The page says what
   is asked for; **Share** brings up Chrome's own permission question, for those
   sites or, when every site was picked, for all of them.
3. The extension reads the cookies and passes them to the app through
   `com.mafold.import`, a small relay the app installs
   (`native/importHost.c`). No network, no port.
4. After that it keeps Mafold in step, one way: when a shared site's cookies
   change, at most once a minute, the shared set is handed over again. If Mafold
   isn't open it tries again every five minutes.

**Stop sharing** in the popup ends it, as does taking the profile out in Mafold
or removing the extension. What was already handed over stays in Mafold until
the profile is taken out there.

## Files

| File | What it is |
|---|---|
| `manifest.json` | `cookies`, `nativeMessaging`, `storage`, `alarms`; host access is optional, asked for at Share. |
| `import.html` / `import.js` | The page the app opens: what is asked for, Share, Not now. |
| `popup.html` / `popup.js` | What is shared now, and Stop sharing. |
| `background.js` | Keeps Mafold in step after Share. |
| `link.js` | The line to the app, and handing the cookies over. |
| `pack.js` | Pure helpers: site names, permission patterns, cookies. |
| `words.js` | The words, in English and both Chineses. |
| `pack.test.mjs` | Tests for `pack.js`. |
| `store/` | The Chrome Web Store listing and the review's answers. |

The app's half is `src/main/browserProfiles/extension/`.

## Protocol (2)

JSON, native-messaging framing.

- extension → app
  - `{type:"hello", v, version, install, why:"page"|"sync"|"installed", nonce?}`
  - `{type:"cookies", cookies:[…]}` — the whole shared set as it is now
  - `{type:"no"}` — Not now
- app → extension
  - `{type:"offer", v, sites}` — `sites` null is every site
  - `{type:"ok", sites}` — taken in
  - `{type:"follow", v, sites}` — go on keeping in step, with these
  - `{type:"stop"}` — nothing is shared any more
  - `{type:"none"}` / `{type:"failed"}` — wasn't waiting for this / couldn't take them in

## Test

```sh
cd browser-ext && node --test                  # pack.js
npx playwright test chromeSignins              # a real Chromium, this extension, the relay and the app
```

## Publishing

`manifest.json` carries a `key` so that an unpacked copy always has the same id
(`EXTENSION_IDS` in the app's `extension/install.ts` lets it in). The Web Store
gives the listing an id of its own: leave `key` out of the package that is
uploaded, then put the store's id in `STORE_ID` there. Until that is set, an
import into a Chrome profile without the extension says it needs the extension
and can't offer to install it. `store/` has the texts and pictures.
