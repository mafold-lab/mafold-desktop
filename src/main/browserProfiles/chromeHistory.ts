// What Chrome remembers of where a profile has been, for the address box's
// suggestions (siteHistory.ts; ops 12-22, history: «带进来»). Read from a copy,
// as its cookies are (chrome.ts): nothing here writes to Chrome, and neither
// file is encrypted, so the Keychain is never asked.

import { onCopy } from "./chrome";
import { MAX_ICON, type BroughtVisit } from "../siteHistory";
import { urlHost } from "../siteHistoryFind";

/** The most pages brought from one profile, the latest first. */
export const MAX_PAGES = 10_000;

/** Chrome counts microseconds from 1601. */
const EPOCH_MS = 11_644_473_600_000;

export function readChromeHistory(db: string, only?: (host: string) => boolean): Promise<BroughtVisit[]> {
  return onCopy(db, (d) => {
    // `last_visit_time` is past 2^53: a millisecond isn't.
    const q = d.prepare(
      `SELECT url, title, visit_count AS visits, typed_count AS typed, last_visit_time / 1000 AS last FROM urls WHERE hidden = 0 AND url LIKE 'http%' ORDER BY last_visit_time DESC LIMIT ${MAX_PAGES}`,
    );
    const out: BroughtVisit[] = [];
    for (const r of q.all() as { url: unknown; title: unknown; visits: unknown; typed: unknown; last: unknown }[]) {
      if (typeof r.url !== "string") continue;
      if (only && !only(urlHost(r.url))) continue;
      out.push({ url: r.url, title: typeof r.title === "string" ? r.title : "", visits: Number(r.visits) || 0, typed: Number(r.typed) || 0, last: Number(r.last) - EPOCH_MS });
    }
    return out;
  });
}

const mime = (b: Uint8Array): string | null =>
  b[0] === 0x89 && b[1] === 0x50 ? "image/png" : b[0] === 0xff && b[1] === 0xd8 ? "image/jpeg" : b[0] === 0x47 && b[1] === 0x49 ? "image/gif" : b[0] === 0x52 && b[1] === 0x49 ? "image/webp" : null;

/** Each host's icon as Chrome keeps it (32 px where it has it), as a `data:`
 *  link: shown without asking any site for anything. */
export function readChromeIcons(db: string, hosts: ReadonlySet<string>): Promise<Map<string, string>> {
  return onCopy(db, (d) => {
    const best = new Map<string, { id: number; off: number }>();
    const q = d.prepare("SELECT m.page_url AS page, b.id AS id, b.width AS width FROM icon_mapping m JOIN favicon_bitmaps b ON b.icon_id = m.icon_id WHERE b.width BETWEEN 16 AND 128");
    for (const r of q.iterate() as IterableIterator<{ page: unknown; id: unknown; width: unknown }>) {
      if (typeof r.page !== "string") continue;
      const host = urlHost(r.page);
      if (!hosts.has(host)) continue;
      const off = Math.abs(Number(r.width) - 32);
      const had = best.get(host);
      if (!had || off < had.off) best.set(host, { id: Number(r.id), off });
    }
    const image = d.prepare("SELECT image_data AS data FROM favicon_bitmaps WHERE id = ?");
    const out = new Map<string, string>();
    for (const [host, b] of best) {
      const data = (image.get(b.id) as { data?: Uint8Array } | undefined)?.data;
      const type = data?.length && data.length <= MAX_ICON ? mime(data) : null;
      if (type) out.set(host, `data:${type};base64,${Buffer.from(data!).toString("base64")}`);
    }
    return out;
  });
}
