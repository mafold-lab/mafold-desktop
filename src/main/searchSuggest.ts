// Google's search suggestions for the address box (cap `site-history`, ops
// 12-22, suggestions: «要»). Asked from here because Google answers no other
// page's script; in a session of its own, in memory, with no cookie in it: what
// was typed goes, and nothing of who typed it. The page asks for searches only
// (never an address, never from an incognito tab), and that is checked again.

import { session as electronSession } from "electron";

import { siteUserAgent } from "./policy";

const PARTITION = "mafold-search-suggest";
const WAIT_MS = 2_500;
export const MAX_ASKED = 120;
const MAX_SAID = 8;

/** Something to search for: not an address, nor the beginning of one, nor an
 *  account's. */
export const isSearch = (typed: string): boolean => {
  const text = typed.trim();
  return text.length > 0 && text.length <= MAX_ASKED && !/:\/\//.test(text) && !(/^\S+$/.test(text) && /[.:/@\\]/.test(text));
};

/** Google's answer: `[typed, [suggestion, …], …, {"google:suggesttype": […]}]`. */
export function readSuggestions(body: string): string[] {
  const v = JSON.parse(body.replace(/^\)\]\}'\s*/, "")) as unknown;
  if (!Array.isArray(v) || !Array.isArray(v[1])) return [];
  const types = (v[4] as { "google:suggesttype"?: unknown } | undefined)?.["google:suggesttype"];
  return (v[1] as unknown[])
    .filter((s, i): s is string => typeof s === "string" && !!s.trim() && s.length <= 200 && (!Array.isArray(types) || types[i] === "QUERY"))
    .slice(0, MAX_SAID);
}

let asking: AbortController | null = null;

export async function searchSuggestions(typed: string, lang: string): Promise<string[]> {
  asking?.abort();
  asking = null;
  if (!isSearch(typed)) return [];
  const mine = (asking = new AbortController());
  const ses = electronSession.fromPartition(PARTITION);
  const url = `https://www.google.com/complete/search?client=chrome&hl=${encodeURIComponent(lang)}&q=${encodeURIComponent(typed.trim())}`;
  try {
    const r = await ses.fetch(url, {
      credentials: "omit",
      cache: "no-store",
      headers: { "User-Agent": siteUserAgent(ses.getUserAgent()) },
      signal: AbortSignal.any([mine.signal, AbortSignal.timeout(WAIT_MS)]),
    });
    return r.ok ? readSuggestions(await r.text()) : [];
  } catch {
    // Another letter was typed, or Google can't be reached: no suggestions.
    return [];
  } finally {
    if (asking === mine) asking = null;
  }
}
