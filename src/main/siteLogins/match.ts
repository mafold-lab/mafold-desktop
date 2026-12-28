// Which page a saved login may go in. The same host (`www.` or not) at the same
// port, and never down: one saved on https is not offered on http, where anyone
// between could read it. Not a sibling (`a.example.com` for `b.example.com`):
// telling a company's hosts from strangers' under one name (`x.github.io`) takes
// the public suffix list, which the shell doesn't carry.

/** `https://github.com` of a web address; null for anything else. */
export function originOfLogin(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

const bare = (host: string): string => host.replace(/^www\./, "");
const port = (u: URL): string => u.port || (u.protocol === "https:" ? "443" : "80");

export function matches(saved: string, page: string): boolean {
  try {
    const [s, p] = [new URL(saved), new URL(page)];
    if (!/^https?:$/.test(p.protocol) || !/^https?:$/.test(s.protocol)) return false;
    if (bare(s.hostname) !== bare(p.hostname)) return false;
    if (s.protocol === p.protocol) return port(s) === port(p);
    // Saved on http, and the site has moved to https since.
    return p.protocol === "https:" && !s.port && !p.port;
  } catch {
    return false;
  }
}

/** A site as a row names it: `github.com`, `localhost:3000`. */
export const siteName = (origin: string): string => {
  try {
    return bare(new URL(origin).host);
  } catch {
    return origin;
  }
};
