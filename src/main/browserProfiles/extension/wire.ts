// What the Mafold Browser Import extension and the app say to each other
// (browser-ext/README.md), as Chrome frames it: four bytes of length, then
// JSON. Pure, so test/chromeExtension covers what is let in.

import type { BrowserCookie, SameSite } from "../cookies";

export const PROTOCOL = 2;

/** A whole Chrome's cookies are a few megabytes; Chrome itself stops at 64. */
export const MAX_FRAME = 64 * 1024 * 1024;

export type Said =
  | { type: "hello"; why: "page" | "installed" | "sync"; install: string; nonce?: string }
  | { type: "cookies"; cookies: BrowserCookie[] }
  | { type: "no" };

/** `sites` null: every site. */
export type Answer =
  | { type: "offer"; v: typeof PROTOCOL; sites: string[] | null }
  | { type: "follow"; v: typeof PROTOCOL; sites: string[] | null }
  | { type: "ok"; sites: string[] | null }
  | { type: "none" }
  | { type: "failed" }
  | { type: "stop" };

export function frame(a: Answer): Buffer {
  const body = Buffer.from(JSON.stringify(a), "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
}

/** Bytes back into whole messages. Null once one claims to be too long. */
export class FrameReader {
  private parts: Buffer[] = [];
  private held = 0;

  push(chunk: Buffer): Buffer[] | null {
    this.parts.push(chunk);
    this.held += chunk.length;
    const out: Buffer[] = [];
    while (this.held >= 4) {
      if (this.parts[0].length < 4) this.parts = [Buffer.concat(this.parts)];
      const n = this.parts[0].readUInt32LE(0);
      if (n > MAX_FRAME) return null;
      if (this.held < 4 + n) break;
      const all = Buffer.concat(this.parts);
      out.push(all.subarray(4, 4 + n));
      const rest = all.subarray(4 + n);
      this.parts = rest.length ? [rest] : [];
      this.held = rest.length;
    }
    return out;
  }
}

const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const SAME_SITE: readonly SameSite[] = ["unspecified", "no_restriction", "lax", "strict"];

/** A cookie as the extension writes one (pack.js `toWireCookie`), or null. */
export function readWireCookie(v: unknown): BrowserCookie | null {
  const c = v as Record<string, unknown> | null;
  if (!c || typeof c !== "object" || !str(c.name, 4096) || !str(c.value, 8192) || !str(c.domain, 254) || !str(c.path, 4096)) return null;
  const bare = c.domain.replace(/^\./, "").toLowerCase();
  if (!bare || /[\s/\\@?#]/.test(bare)) return null;
  const expires = typeof c.expirationDate === "number" && Number.isFinite(c.expirationDate) ? Math.floor(c.expirationDate) : undefined;
  return {
    host: c.hostOnly === true ? bare : `.${bare}`,
    name: c.name,
    value: c.value,
    path: c.path || "/",
    secure: c.secure === true,
    httpOnly: c.httpOnly === true,
    sameSite: SAME_SITE.find((s) => s === c.sameSite) ?? "unspecified",
    ...(expires === undefined ? null : { expires }),
  };
}

export function readSaid(body: Buffer): Said | null {
  let m: Record<string, unknown> | null;
  try {
    m = JSON.parse(body.toString("utf8")) as Record<string, unknown> | null;
  } catch {
    return null;
  }
  if (!m || typeof m !== "object") return null;
  if (m.type === "no") return { type: "no" };
  if (m.type === "cookies" && Array.isArray(m.cookies)) {
    return { type: "cookies", cookies: m.cookies.map(readWireCookie).filter((c): c is BrowserCookie => c !== null) };
  }
  if (m.type === "hello" && m.v === PROTOCOL && (m.why === "page" || m.why === "installed" || m.why === "sync") && str(m.install, 64) && /^[0-9a-f-]{36}$/.test(m.install)) {
    return { type: "hello", why: m.why, install: m.install, ...(str(m.nonce, 64) ? { nonce: m.nonce } : null) };
  }
  return null;
}
