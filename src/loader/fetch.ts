// Asking for a newer `desktop.js@` and bringing it down: the same doors, lanes
// and rules as a phone's bundle (mafold-api bundle_update.rs), as the platform
// `desktop`, and with no account — this runs before any page has signed in, and
// must go on working under a main process that broke the page.

import { createHash } from "node:crypto";

import { MAX_BYTES, openBundle, PLATFORM, type Expect } from "./bundle";

export interface Ask {
  api: string;
  abi: number;
  binary: string;
  lane: "nightly" | "stable";
  /** The newest revision this computer has. */
  have: number;
  bad: readonly number[];
  key?: string;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** The newer revision, checked, or null: there is none for this binary. */
export async function fetchNewer(ask: Ask, fetch: Fetch): Promise<{ rev: number; raw: Buffer } | null> {
  const r = await fetch(`${ask.api}/api/appBundleCheck`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ platform: PLATFORM, abi: ask.abi, js_rev: ask.have, binary_version: ask.binary, channel: ask.lane }),
  });
  if (!r.ok) throw new Error(`the check answered ${r.status}`);
  const said = ((await r.json()) as { result?: { available?: boolean; js_rev?: number; size?: number; sha256?: string } }).result;
  const rev = said?.available ? said.js_rev : undefined;
  if (!rev || rev <= ask.have || ask.bad.includes(rev)) return null;
  if (!said?.size || said.size > MAX_BYTES) throw new Error(`revision ${rev} is ${said?.size} bytes`);

  const q = new URLSearchParams({ platform: PLATFORM, abi: String(ask.abi), binary_version: ask.binary, channel: ask.lane });
  const d = await fetch(`${ask.api}/api/appBundleDownload?${q}`);
  if (!d.ok) throw new Error(`the download answered ${d.status}`);
  const raw = Buffer.from(await d.arrayBuffer());
  if (createHash("sha256").update(raw).digest("hex") !== said.sha256) throw new Error(`revision ${rev} arrived damaged`);
  const want: Expect = { abi: ask.abi, rev, binary: ask.binary, ...(ask.key ? { key: ask.key } : {}) };
  openBundle(raw, want);
  return { rev, raw };
}
