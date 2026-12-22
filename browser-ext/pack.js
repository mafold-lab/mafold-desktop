// Pure helpers — no `chrome.*`, no DOM — so plain node can test them
// (pack.test.mjs).

/** What the extension and the app speak (README.md). */
export const PROTOCOL = 2;

/** A site as the app names one ("github.com", "localhost", "10.0.0.2"), or null. */
export function cleanSite(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase().replace(/^\.+/, "").replace(/\.+$/, "");
  return /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/.test(s) && s.length <= 253 ? s : null;
}

/** The app's `sites`: null is every site; a list, only those. Anything that
 *  isn't either is an empty list: never more than was asked. */
export function cleanSites(raw) {
  if (raw === null) return null;
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map(cleanSite).filter(Boolean))];
}

const isAddress = (site) => /^\d{1,3}(\.\d{1,3}){3}$/.test(site);

/** What Chrome is asked to allow: the sites and everything under them, or all. */
export function patternsFor(sites) {
  if (sites === null) return ["*://*/*"];
  return sites.map((s) => (isAddress(s) || !s.includes(".") ? `*://${s}/*` : `*://*.${s}/*`));
}

/** `domain` (a cookie's) is `site` or under it. */
export function under(domain, site) {
  const d = domain.toLowerCase().replace(/^\./, "");
  return d === site || d.endsWith(`.${site}`);
}

export const cookiesOf = (cookies, sites) => (sites === null ? cookies : cookies.filter((c) => sites.some((s) => under(c.domain, s))));

/** A `chrome.cookies.Cookie` as the app takes it: only what a browser needs
 *  to send it again. */
export function toWireCookie(c) {
  return {
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path,
    secure: !!c.secure,
    httpOnly: !!c.httpOnly,
    sameSite: c.sameSite ?? "unspecified",
    hostOnly: !!c.hostOnly,
    // Seconds; absent for a session cookie.
    ...(typeof c.expirationDate === "number" ? { expirationDate: c.expirationDate } : {}),
  };
}
