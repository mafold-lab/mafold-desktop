// The Windows taskbar has no badge count — `app.setBadgeCount` is macOS/Linux
// only — so on Windows the number is drawn into a small overlay icon
// (`BrowserWindow.setOverlayIcon`). That needs a PNG at runtime, and pulling an
// image library into the main process for a red dot with a digit in it would
// be the wrong trade: this file draws it with a 3×5 digit font and encodes the
// PNG with node's own zlib.

import { deflateSync } from "node:zlib";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

const crc32 = (buf: Buffer): number => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const chunk = (type: string, data: Buffer): Buffer => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

/** Encode straight RGBA (row-major, 4 bytes per pixel) as a PNG. */
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  if (rgba.length !== width * height * 4) throw new Error("rgba size mismatch");
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  // compression, filter, interlace = 0
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// 3×5 glyphs, one string per row, `#` = ink: small enough that "9+" sits in a
// pill about ⅔ of the slot even at 16 px, where each dot is one pixel.
const GLYPHS: Record<string, string[]> = {
  "0": ["###", "# #", "# #", "# #", "###"],
  "1": [" # ", "## ", " # ", " # ", "###"],
  "2": ["###", "  #", "###", "#  ", "###"],
  "3": ["###", "  #", " ##", "  #", "###"],
  "4": ["# #", "# #", "###", "  #", "  #"],
  "5": ["###", "#  ", "###", "  #", "###"],
  "6": ["###", "#  ", "###", "# #", "###"],
  "7": ["###", "  #", "  #", "  #", "  #"],
  "8": ["###", "# #", "###", "# #", "###"],
  "9": ["###", "# #", "###", "  #", "###"],
  "+": ["   ", " # ", "###", " # ", "   "],
};
const GLYPH_H = 5;

/** What the overlay says: the count up to 9, then "9+". Empty for zero. */
export const badgeText = (count: number): string =>
  !Number.isFinite(count) || count <= 0 ? "" : count > 9 ? "9+" : String(Math.floor(count));

/** The overlay's size in pixels on a screen scaled by `scale`: Windows draws
 *  it as a small icon, 16×16 at 100%. A picture of exactly that size is shown
 *  pixel for pixel; any other size is resampled and the digits smear. */
export const badgeSize = (scale: number): number =>
  Math.max(16, Math.round(16 * (Number.isFinite(scale) && scale > 0 ? scale : 1)));

/** A red pill with white text, about ⅔ of the `size`×`size` slot and centred
 *  in it, ringed in `ring` (the taskbar's colour) so it stands off the icon.
 *  Straight RGBA. Digits are whole pixels, never scaled by a fraction. */
export function renderBadge(text: string, size = 16, ring: [number, number, number] = [0xee, 0xee, 0xee]): Uint8Array {
  const px = new Uint8Array(size * size * 4);
  const glyphs = [...text].map((c) => GLYPHS[c]).filter(Boolean);
  const g = Math.max(1, Math.floor(size / 16)); // pixels per glyph dot
  const textW = glyphs.reduce((w, rows, i) => w + rows[0].length * g + (i ? g : 0), 0);
  const ringW = Math.max(1, Math.round(size / 16));
  const pad = Math.max(2, Math.round(size / 8));
  const h = GLYPH_H * g + 2 * pad;
  const w = Math.min(Math.max(h, textW + 2 * pad), size - 2 * ringW);
  const x0 = Math.floor((size - w) / 2);
  const y0 = Math.floor((size - h) / 2);
  // Coverage of a pill (a rect with fully round ends), supersampled for its edge.
  const SS = 4;
  const pill = (x: number, y: number, l: number, t: number, pw: number, ph: number): number => {
    const r = ph / 2;
    let cover = 0;
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const fx = x + (sx + 0.5) / SS;
        const fy = y + (sy + 0.5) / SS;
        const cx = Math.min(Math.max(fx, l + r), l + pw - r);
        const dx = fx - cx;
        const dy = fy - (t + r);
        if (dx * dx + dy * dy <= r * r) cover++;
      }
    }
    return cover / (SS * SS);
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const outer = pill(x, y, x0 - ringW, y0 - ringW, w + 2 * ringW, h + 2 * ringW);
      if (outer === 0) continue;
      const inner = pill(x, y, x0, y0, w, h);
      const i = (y * size + x) * 4;
      px[i] = Math.round(0xe5 * inner + ring[0] * (1 - inner));
      px[i + 1] = Math.round(0x48 * inner + ring[1] * (1 - inner));
      px[i + 2] = Math.round(0x4d * inner + ring[2] * (1 - inner));
      px[i + 3] = Math.round(outer * 255);
    }
  }
  const tx = x0 + Math.floor((w - textW) / 2);
  const ty = y0 + Math.floor((h - GLYPH_H * g) / 2);
  let gx = tx;
  for (const rows of glyphs) {
    rows.forEach((row, ry) => {
      [...row].forEach((ch, rx) => {
        if (ch !== "#") return;
        for (let yy = 0; yy < g; yy++) {
          for (let xx = 0; xx < g; xx++) {
            const x = gx + rx * g + xx;
            const y = ty + ry * g + yy;
            if (x < 0 || y < 0 || x >= size || y >= size) continue;
            const i = (y * size + x) * 4;
            px[i] = px[i + 1] = px[i + 2] = px[i + 3] = 0xff;
          }
        }
      });
    });
    gx += rows[0].length * g + g;
  }
  return px;
}

export const badgePng = (count: number, size = 16, ring?: [number, number, number]): Buffer | null => {
  const text = badgeText(count);
  return text ? encodePng(size, size, renderBadge(text, size, ring)) : null;
};
