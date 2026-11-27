// png-squeeze-01-run-20261127: squeeze 1280x720 RGBA screenshots into the smallest
// lossless PNG, within one 60s wall budget for a set of 8.
//
// Design (measured on the practice set, total 701,087 / 1,000,000):
//  - Per instance, pick ONE colour type by a deterministic rule from the pixels:
//      all grey   -> 0 (opaque) or 4 (grey+alpha)
//      <=256 distinct RGBA colours -> 3 (palette, frequency-desc order, +tRNS if any alpha < 255)
//      all opaque -> 2 (RGB)
//      otherwise  -> 6 (RGBA). Alpha is never dropped.
//  - For that colour type, build 7 filtered candidate streams in one/two passes over
//    the rows (all 5 PNG filters computed once per row): minsum, entropy-2pass,
//    all-None, all-Sub, all-Up, all-Average, all-Paeth.
//  - Deflate each candidate with Node zlib level 9, strategy 0 and strategy 1
//    (Z_FILTERED), and keep the smallest ACTUAL PNG. Fixed work only: at most
//    7 strategies x 2 zlib settings = 14 deflates per instance, no wall clock,
//    no randomness, no environment-dependent variation. Output is byte-for-byte
//    deterministic.
//  - PNG writer: only IHDR / PLTE / tRNS / IDAT / IEND, bit depth 8, one zlib
//    stream, correct CRCs. Input/output dirs from MAKEFUN_INPUT_DIR /
//    MAKEFUN_OUTPUT_DIR (the grader's /bot is read-only, so never write to cwd).
//
// Node 22, standard library only. Erasable TypeScript.

import { deflateSync, inflateSync } from 'node:zlib';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const W = 1280;
const H = 720;
const N = W * H;
const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------- CRC-32 (PNG's ISO 3309) ----------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

// ---------- PNG writer ----------
const SIG = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

function pngOf(chunks: Array<[string, Uint8Array]>): Uint8Array {
  let size = SIG.length;
  for (const [, d] of chunks) size += 12 + d.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set(SIG, 0);
  let at = SIG.length;
  for (const [type, data] of chunks) {
    view.setUint32(at, data.length);
    out[at + 4] = type.charCodeAt(0);
    out[at + 5] = type.charCodeAt(1);
    out[at + 6] = type.charCodeAt(2);
    out[at + 7] = type.charCodeAt(3);
    out.set(data, at + 8);
    view.setUint32(at + 8 + data.length, crc32(out, at + 4, at + 8 + data.length));
    at += 12 + data.length;
  }
  return out;
}

function ihdrOf(width: number, height: number, colourType: number): Uint8Array {
  const d = new Uint8Array(13);
  new DataView(d.buffer).setUint32(0, width);
  new DataView(d.buffer).setUint32(4, height);
  d[8] = 8;
  d[9] = colourType;
  return d;
}

// ---------- PNG reader (input screenshots: colour type 6, stored PNG) ----------
// Full unfiltering for all 5 filter types, so the decoder is correct for any
// conforming type-6 input, not just unfiltered rows.
function decodeRgba(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 8 || SIG.some((b, i) => bytes[i] !== b)) throw new Error('bad PNG signature');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let width = 0;
  let height = 0;
  let colourType = -1;
  const idat: Uint8Array[] = [];
  while (at + 12 <= bytes.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + len);
    at += 12 + len;
    if (type === 'IHDR') {
      const dv = new DataView(data.buffer, data.byteOffset, 13);
      width = dv.getUint32(0);
      height = dv.getUint32(4);
      if (data[8] !== 8 || data[12] !== 0) throw new Error('unsupported IHDR');
      colourType = data[9];
      if (colourType !== 6) throw new Error(`input colour type ${colourType}, expected 6`);
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  const raw = inflateSync(idat.length === 1 ? idat[0] : Buffer.concat(idat));
  const stride = width * 4;
  if (raw.length !== height * (stride + 1)) throw new Error('unexpected inflated size');
  const rgba = new Uint8Array(N * 4);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const o = y * stride;
    const p = o - stride;
    if (ft === 0) {
      rgba.set(raw.subarray(src, src + stride), o);
    } else if (ft === 1) {
      for (let i = 0; i < stride; i++) rgba[o + i] = raw[src + i] + (i >= 4 ? rgba[o + i - 4] : 0);
    } else if (ft === 2) {
      for (let i = 0; i < stride; i++) rgba[o + i] = raw[src + i] + (y > 0 ? rgba[p + i] : 0);
    } else if (ft === 3) {
      for (let i = 0; i < stride; i++) {
        rgba[o + i] = raw[src + i] + (((i >= 4 ? rgba[o + i - 4] : 0) + (y > 0 ? rgba[p + i] : 0)) >> 1);
      }
    } else if (ft === 4) {
      for (let i = 0; i < stride; i++) {
        const a = i >= 4 ? rgba[o + i - 4] : 0;
        const b = y > 0 ? rgba[p + i] : 0;
        const c = y > 0 && i >= 4 ? rgba[p + i - 4] : 0;
        const pr = a + b - c;
        const pa = pr > a ? pr - a : a - pr;
        const pb = pr > b ? pr - b : b - pr;
        const pc = pr > c ? pr - c : c - pr;
        rgba[o + i] = raw[src + i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
    } else {
      throw new Error(`bad filter type ${ft}`);
    }
  }
  return rgba;
}

// ---------- PNG filters ----------
// Filter row `cur` (stride samples, bpp bytes per pixel) against `prev` into `out`.
function filterRow(type: number, cur: Uint8Array, prev: Uint8Array | null, bpp: number, out: Uint8Array): void {
  const n = cur.length;
  if (type === 0) {
    out.set(cur);
  } else if (type === 1) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (i >= bpp ? cur[i - bpp] : 0);
  } else if (type === 2) {
    if (prev === null) {
      out.set(cur);
    } else {
      for (let i = 0; i < n; i++) out[i] = cur[i] - prev[i];
    }
  } else if (type === 3) {
    for (let i = 0; i < n; i++) {
      out[i] = cur[i] - (((i >= bpp ? cur[i - bpp] : 0) + (prev === null ? 0 : prev[i])) >> 1);
    }
  } else {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev === null ? 0 : prev[i];
      const c = prev !== null && i >= bpp ? prev[i - bpp] : 0;
      const p = a + b - c;
      const pa = p > a ? p - a : a - p;
      const pb = p > b ? p - b : b - p;
      const pc = p > c ? p - c : c - p;
      out[i] = cur[i] - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
    }
  }
}

// Sum of |signed byte| of a filtered row: the minsum heuristic's cost.
function signedSum(row: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    s += v < 128 ? v : 256 - v;
  }
  return s;
}

// ---------- Colour-type selection ----------
interface ColourChoice {
  samples: Uint8Array;
  bpp: number;
  colourType: number;
  extra: Array<[string, Uint8Array]>;
}

function chooseColour(rgba: Uint8Array): ColourChoice {
  let allOpaque = true;
  let allGrey = true;
  const colours = new Map<number, number>();
  for (let i = 0; i < N; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    const a = rgba[i * 4 + 3];
    if (a !== 255) allOpaque = false;
    if (r !== g || g !== b) allGrey = false;
    if (colours.size <= 256) {
      const key = (r << 24) | (g << 16) | (b << 8) | a;
      colours.set(key, (colours.get(key) ?? 0) + 1);
    }
  }
  if (allGrey) {
    if (allOpaque) {
      const g = new Uint8Array(N);
      for (let i = 0; i < N; i++) g[i] = rgba[i * 4];
      return { samples: g, bpp: 1, colourType: 0, extra: [] };
    }
    const ga = new Uint8Array(N * 2);
    for (let i = 0, d = 0; i < N; i++, d += 2) {
      ga[d] = rgba[i * 4];
      ga[d + 1] = rgba[i * 4 + 3];
    }
    return { samples: ga, bpp: 2, colourType: 4, extra: [] };
  }
  if (colours.size <= 256) {
    const entries = [...colours.entries()].sort((x, y) => y[1] - x[1]); // frequency-desc
    const pal = new Uint8Array(entries.length * 3);
    const trns = new Uint8Array(entries.length);
    const lut = new Map<number, number>();
    entries.forEach(([c], idx) => {
      pal[idx * 3] = (c >>> 24) & 255;
      pal[idx * 3 + 1] = (c >>> 16) & 255;
      pal[idx * 3 + 2] = (c >>> 8) & 255;
      trns[idx] = c & 255;
      lut.set(c, idx);
    });
    const idx = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      idx[i] = lut.get((rgba[i * 4] << 24) | (rgba[i * 4 + 1] << 16) | (rgba[i * 4 + 2] << 8) | rgba[i * 4 + 3])!;
    }
    const extra: Array<[string, Uint8Array]> = [['PLTE', pal]];
    // tRNS: trim trailing opaque entries (entries past its length are opaque).
    let trnsLen = entries.length;
    while (trnsLen > 0 && trns[trnsLen - 1] === 255) trnsLen--;
    if (trnsLen > 0) extra.push(['tRNS', trns.subarray(0, trnsLen)]);
    return { samples: idx, bpp: 1, colourType: 3, extra };
  }
  if (allOpaque) {
    const rgb = new Uint8Array(N * 3);
    for (let i = 0, d = 0; i < N; i++, d += 3) {
      rgb[d] = rgba[i * 4];
      rgb[d + 1] = rgba[i * 4 + 1];
      rgb[d + 2] = rgba[i * 4 + 2];
    }
    return { samples: rgb, bpp: 3, colourType: 2, extra: [] };
  }
  return { samples: rgba, bpp: 4, colourType: 6, extra: [] };
}

// ---------- Filter search ----------
// Build the 7 candidate filtered streams for one colour-type's samples.
// Pass 1 computes all 5 filters per row once and fills minsum + all-N streams
// while accumulating the minsum stream's byte frequencies. Pass 2 re-filters
// each row and picks the lowest zero-order-entropy-cost filter per row.
function buildCandidates(samples: Uint8Array, bpp: number): Uint8Array[] {
  const stride = W * bpp;
  const rowLen = stride + 1;
  const raws: Uint8Array[] = [];
  // indices: 0 minsum, 1 entropy2, 2 all0, 3 all1, 4 all2, 5 all3, 6 all4
  for (let k = 0; k < 7; k++) raws.push(new Uint8Array(H * rowLen));
  const trial: Uint8Array[] = [];
  for (let t = 0; t < 5; t++) trial.push(new Uint8Array(stride));
  const freq = new Float64Array(256);

  for (let y = 0; y < H; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    let bestSum = Infinity;
    let bestType = 0;
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prev, bpp, trial[t]);
      const s = signedSum(trial[t]);
      if (s < bestSum) {
        bestSum = s;
        bestType = t;
      }
      // all-N stream t lives at raws[2 + t].
      const dst = raws[2 + t];
      dst[y * rowLen] = t;
      dst.set(trial[t], y * rowLen + 1);
    }
    const minDst = raws[0];
    minDst[y * rowLen] = bestType;
    minDst.set(trial[bestType], y * rowLen + 1);
    const tb = trial[bestType];
    for (let i = 0; i < stride; i++) freq[tb[i]]++;
  }

  // Entropy-2pass: cost per byte value from the minsum stream's frequencies.
  const total = H * stride;
  const cost = new Float64Array(256);
  for (let v = 0; v < 256; v++) {
    cost[v] = freq[v] > 0 ? Math.log2(total) - Math.log2(freq[v]) : 0;
  }
  const entDst = raws[1];
  for (let y = 0; y < H; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    let bestCost = Infinity;
    let bestType = 0;
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prev, bpp, trial[t]);
      let c = 0;
      const tr = trial[t];
      for (let i = 0; i < stride; i++) c += cost[tr[i]];
      if (c < bestCost) {
        bestCost = c;
        bestType = t;
      }
    }
    entDst[y * rowLen] = bestType;
    entDst.set(trial[bestType], y * rowLen + 1);
  }
  return raws;
}

// ---------- Per-instance encode ----------
function encodeInstance(rgba: Uint8Array): Uint8Array {
  const choice = chooseColour(rgba);
  const raws = buildCandidates(choice.samples, choice.bpp);
  let best: Uint8Array | null = null;
  for (const raw of raws) {
    for (const strategy of [0, 1]) {
      const compressed = deflateSync(raw, { level: 9, strategy });
      const png = pngOf([
        ['IHDR', ihdrOf(W, H, choice.colourType)],
        ...choice.extra,
        ['IDAT', new Uint8Array(compressed)],
        ['IEND', new Uint8Array(0)],
      ]);
      if (best === null || png.length < best.length) best = png;
    }
  }
  return best!;
}

// ---------- Main ----------
for (const id of readdirSync(INPUT).sort()) {
  const rgba = decodeRgba(new Uint8Array(readFileSync(join(INPUT, id, 'image.png'))));
  const png = encodeInstance(rgba);
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'image.png'), png);
}
