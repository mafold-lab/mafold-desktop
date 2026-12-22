# Chrome Web Store — permission justifications

The review asks for a reason for each permission. These are the answers.

## `cookies`

To read the sign-in cookies of the sites the person allows, and hand them to the
Mafold desktop app on the same computer. This is the extension's single purpose.
It also hears when a cookie of a shared site changes, to hand it over again.

## `nativeMessaging`

To talk to the Mafold desktop app on the same computer, over a local host
(`com.mafold.import`) that the app installs. The app says which sites the person
picked, and gets their cookies. There is no network call.

## `storage`

To keep, in `chrome.storage.local`, which sites are shared and a random name for
this copy of the extension, by which the app knows which Chrome profile it is
in. No cookies and no sign-in data are stored.

## `alarms`

To hand changes over at most once a minute rather than on every cookie change,
and to try again five minutes later when Mafold isn't open.

## Host permissions — `optional_host_permissions: *://*/*`

Host access is **not** granted at install. When the person presses Share, the
extension asks Chrome for the sites they picked in the app, each with its
subdomains. If they picked every site, it asks for all sites, and Chrome's
question says so. The broad pattern is declared because the person may pick any
site, or all of them.

## Remote code

None. All code is in the package. No `eval`, no remotely hosted scripts, no
network fetches.
