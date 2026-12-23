// A `desktop.js@<n>` bundle: the shell's own JavaScript, for a binary that is
// already installed. One text file —
//
//   {"files":{"dist/main/index.js":"…","dist/preload/index.js":"…","static/…":"…"}}
//   //# mafold-ota v1 built_for=<X.Y.Z> sig=<base64 DER ECDSA>
//
// — signed exactly as a phone's app.js@ bundle is, by the same key
// (release-rn-bundle.yml; OtaSignature.kt and MafoldOtaSignature are the other
// two readers): P-256 over
//
//   mafold-ota/v1\ndesktop\n<abi>\n<rev>\n<built_for>\n<sha256 of the bytes before the last line>
//
// So it can't be replayed as another platform's, another abi's or another
// revision's. Checked when it is downloaded AND at every start: the file lies
// in the person's own data directory, where any program of theirs can write,
// and what is in it runs with everything macOS has granted Mafold.
//
// Pure (no Electron): test/loader.spec.ts.

import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";

/** mafold-rn/ota-signing-public.pem (test/loader.spec.ts keeps them equal). */
export const PUBLIC_KEY_B64 = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEQo1qnOR6PJwYcnSveab29r5b1+szBWzYp309UTQan2rFYwaR5ubrDR8fZg105Q+8dPREbHREYFEGZMRLoBXARQ==";

export const PLATFORM = "desktop";
export const MAIN = "dist/main/index.js";
/** Ten times what one is today. */
export const MAX_BYTES = 16 * 1024 * 1024;

const MARK = "\n//# mafold-ota v1 ";
/** Where a bundle may put a file, below its own folder. */
const NAME = /^(dist\/(main|preload)|static)\/[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/;

export interface Bundle {
  rev: number;
  builtFor: string;
  /** Text files by path. `dist/main/index.js` is always one. */
  files: Record<string, string>;
}

export interface Expect {
  abi: number;
  rev: number;
  /** The binary's version: a bundle built for an older one is behind it. */
  binary: string;
  /** Base64 SPKI. */
  key?: string;
}

/** "0.1.47" newer than "0.1.46"? Dotted numbers; a missing part is 0. */
export function newer(a: string, b: string): boolean {
  const x = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const y = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

/** What `message` the signature is over. */
export const signedMessage = (abi: number, rev: number, builtFor: string, body: Buffer): Buffer =>
  Buffer.from(`mafold-ota/v1\n${PLATFORM}\n${abi}\n${rev}\n${builtFor}\n${createHash("sha256").update(body).digest("hex")}`);

/** The bundle in `raw`, or an Error saying why it isn't one we may run. */
export function openBundle(raw: Buffer, want: Expect): Bundle {
  const at = raw.lastIndexOf(MARK);
  if (at < 0 || raw.length - at > 1024) throw new Error("it is not signed");
  const line = raw.subarray(at + MARK.length).toString("utf8").replace(/\n$/, "");
  const field = (name: string) => line.split(" ").find((f) => f.startsWith(`${name}=`))?.slice(name.length + 1) ?? "";
  const builtFor = field("built_for");
  const sig = field("sig");
  if (line.includes("\n") || !builtFor || !sig) throw new Error("it is not signed");
  const body = raw.subarray(0, at);
  const key = createPublicKey({ key: Buffer.from(want.key ?? PUBLIC_KEY_B64, "base64"), format: "der", type: "spki" });
  if (!verifySignature("sha256", signedMessage(want.abi, want.rev, builtFor, body), key, Buffer.from(sig, "base64"))) throw new Error("its signature doesn't verify");
  if (newer(want.binary, builtFor)) throw new Error(`it was built for ${builtFor}; this is ${want.binary}`);

  const files = (JSON.parse(body.toString("utf8")) as { files?: unknown } | null)?.files;
  if (!files || typeof files !== "object") throw new Error("it holds no files");
  for (const [name, text] of Object.entries(files)) {
    if (!NAME.test(name) || typeof text !== "string") throw new Error(`it holds ${JSON.stringify(name)}`);
  }
  if (!Object.hasOwn(files, MAIN)) throw new Error(`it holds no ${MAIN}`);
  return { rev: want.rev, builtFor, files: files as Record<string, string> };
}
