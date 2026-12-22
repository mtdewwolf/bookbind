import { MAX_ARTWORK_DIMENSION, MAX_ARTWORK_PIXELS } from "./artwork";
import { crc32Range } from "./publication-files";

// ---------------------------------------------------------------------------
// Pure TypeScript straight-RGBA PNG decoder.
//
// Decodes standard non-interlaced PNG images (color types 0, 2, 3, 4, 6;
// filters 0-4) using an injected zlib `inflate` callback so `@bookbind/core`
// stays runtime-independent and Electron main never relies on platform-
// dependent `nativeImage.toBitmap()` pixel layouts or premultiplied alpha.
// ---------------------------------------------------------------------------

export interface RasterRgba {
  width: number;
  height: number;
  /** Straight (non-premultiplied) RGBA pixels, length = width * height * 4. */
  rgba: Uint8Array;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

function readU16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function chunkType(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function downscaleRgba(src: RasterRgba, maxDim: number): RasterRgba {
  if (src.width <= maxDim && src.height <= maxDim) return src;
  const scale = maxDim / Math.max(src.width, src.height);
  const width = Math.max(1, Math.round(src.width * scale));
  const height = Math.max(1, Math.round(src.height * scale));
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(src.height - 1, Math.floor(((y + 0.5) / height) * src.height));
    const srcRow = sy * src.width;
    const dstRow = y * width;
    for (let x = 0; x < width; x++) {
      const sx = Math.min(src.width - 1, Math.floor(((x + 0.5) / width) * src.width));
      const s = (srcRow + sx) * 4;
      const d = (dstRow + x) * 4;
      rgba[d] = src.rgba[s] ?? 0;
      rgba[d + 1] = src.rgba[s + 1] ?? 0;
      rgba[d + 2] = src.rgba[s + 2] ?? 0;
      rgba[d + 3] = src.rgba[s + 3] ?? 255;
    }
  }
  return { width, height, rgba };
}

export function decodePngRgba(
  bytes: Uint8Array,
  inflate: (zlibData: Uint8Array, maxOutputLength: number) => Uint8Array,
  maxDim?: number,
): RasterRgba | null {
  if (bytes.length < 45) return null;
  for (let i = 0; i < PNG_SIG.length; i++) {
    if (bytes[i] !== PNG_SIG[i]) return null;
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatParts: Uint8Array[] = [];
  let sawIhdr = false;
  let sawIend = false;

  while (offset + 12 <= bytes.length) {
    const length = readU32BE(bytes, offset);
    const type = chunkType(bytes, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) return null;
    const expectedCrc = readU32BE(bytes, dataEnd);
    if (crc32Range(bytes, offset + 4, dataEnd) !== expectedCrc) return null;

    if (!sawIhdr) {
      if (type !== "IHDR" || length !== 13) return null;
      width = readU32BE(bytes, dataStart);
      height = readU32BE(bytes, dataStart + 4);
      bitDepth = bytes[dataStart + 8] ?? 0;
      colorType = bytes[dataStart + 9] ?? 0;
      const compression = bytes[dataStart + 10] ?? 0;
      const filter = bytes[dataStart + 11] ?? 0;
      const interlace = bytes[dataStart + 12] ?? 0;
      if (
        width < 1 ||
        height < 1 ||
        width > MAX_ARTWORK_DIMENSION ||
        height > MAX_ARTWORK_DIMENSION ||
        width * height > MAX_ARTWORK_PIXELS ||
        compression !== 0 ||
        filter !== 0 ||
        interlace !== 0
      )
        return null;
      sawIhdr = true;
    } else if (type === "PLTE") {
      if (length === 0 || length % 3 !== 0) return null;
      palette = bytes.subarray(dataStart, dataEnd);
    } else if (type === "tRNS") {
      trns = bytes.subarray(dataStart, dataEnd);
    } else if (type === "IDAT") {
      idatParts.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      if (length !== 0) return null;
      sawIend = true;
      offset = dataEnd + 4;
      break;
    }
    offset = dataEnd + 4;
  }

  if (!sawIhdr || !sawIend || offset !== bytes.length || idatParts.length === 0) return null;

  const channelsByType: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const channels = channelsByType[colorType];
  if (!channels) return null;
  if (colorType === 3) {
    if (!palette || ![1, 2, 4, 8].includes(bitDepth)) return null;
  } else if (colorType === 0) {
    if (![1, 2, 4, 8, 16].includes(bitDepth)) return null;
  } else if (bitDepth !== 8 && bitDepth !== 16) {
    return null;
  }

  const bitsPerPixel = channels * bitDepth;
  const rowBytes = Math.ceil((width * bitsPerPixel) / 8);
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const expectedRawLength = height * (rowBytes + 1);

  const totalIdat = idatParts.reduce((sum, part) => sum + part.length, 0);
  const compressed = new Uint8Array(totalIdat);
  let pos = 0;
  for (const part of idatParts) {
    compressed.set(part, pos);
    pos += part.length;
  }

  let raw: Uint8Array;
  try {
    raw = inflate(compressed, expectedRawLength);
  } catch {
    return null;
  }

  if (raw.length !== expectedRawLength) return null;

  const prev = new Uint8Array(rowBytes);
  const curr = new Uint8Array(rowBytes);
  const rgba = new Uint8Array(width * height * 4);

  const trnsGray = colorType === 0 && trns && trns.length >= 2 ? readU16BE(trns, 0) : -1;
  const trnsRgb =
    colorType === 2 && trns && trns.length >= 6
      ? [readU16BE(trns, 0), readU16BE(trns, 2), readU16BE(trns, 4)]
      : null;

  for (let y = 0; y < height; y++) {
    const rowStart = y * (rowBytes + 1);
    const filterType = raw[rowStart] ?? 0;
    for (let i = 0; i < rowBytes; i++) {
      const xByte = raw[rowStart + 1 + i] ?? 0;
      const a = i >= bpp ? (curr[i - bpp] ?? 0) : 0;
      const b = prev[i] ?? 0;
      const c = i >= bpp ? (prev[i - bpp] ?? 0) : 0;
      let val: number;
      if (filterType === 0) val = xByte;
      else if (filterType === 1) val = (xByte + a) & 0xff;
      else if (filterType === 2) val = (xByte + b) & 0xff;
      else if (filterType === 3) val = (xByte + ((a + b) >> 1)) & 0xff;
      else if (filterType === 4) val = (xByte + paeth(a, b, c)) & 0xff;
      else return null;
      curr[i] = val;
    }

    const outRow = y * width * 4;
    if (colorType === 6) {
      const step = bitDepth === 16 ? 8 : 4;
      const ch = bitDepth === 16 ? 2 : 1;
      for (let x = 0; x < width; x++) {
        const s = x * step;
        const d = outRow + x * 4;
        rgba[d] = curr[s] ?? 0;
        rgba[d + 1] = curr[s + ch] ?? 0;
        rgba[d + 2] = curr[s + ch * 2] ?? 0;
        rgba[d + 3] = curr[s + ch * 3] ?? 255;
      }
    } else if (colorType === 2) {
      const step = bitDepth === 16 ? 6 : 3;
      const ch = bitDepth === 16 ? 2 : 1;
      for (let x = 0; x < width; x++) {
        const s = x * step;
        const d = outRow + x * 4;
        const r = curr[s] ?? 0;
        const g = curr[s + ch] ?? 0;
        const b = curr[s + ch * 2] ?? 0;
        const rawR = bitDepth === 16 ? readU16BE(curr, s) : r;
        const rawG = bitDepth === 16 ? readU16BE(curr, s + 2) : g;
        const rawB = bitDepth === 16 ? readU16BE(curr, s + 4) : b;
        const transparent =
          trnsRgb !== null && rawR === trnsRgb[0] && rawG === trnsRgb[1] && rawB === trnsRgb[2];
        rgba[d] = r;
        rgba[d + 1] = g;
        rgba[d + 2] = b;
        rgba[d + 3] = transparent ? 0 : 255;
      }
    } else if (colorType === 4) {
      const step = bitDepth === 16 ? 4 : 2;
      const ch = bitDepth === 16 ? 2 : 1;
      for (let x = 0; x < width; x++) {
        const s = x * step;
        const d = outRow + x * 4;
        const g = curr[s] ?? 0;
        rgba[d] = g;
        rgba[d + 1] = g;
        rgba[d + 2] = g;
        rgba[d + 3] = curr[s + ch] ?? 255;
      }
    } else if (colorType === 0) {
      const maxVal = (1 << bitDepth) - 1;
      for (let x = 0; x < width; x++) {
        let sample: number;
        if (bitDepth === 16) sample = readU16BE(curr, x * 2);
        else if (bitDepth === 8) sample = curr[x] ?? 0;
        else {
          const bitPos = x * bitDepth;
          const byte = curr[bitPos >> 3] ?? 0;
          const shift = 8 - bitDepth - (bitPos & 7);
          sample = (byte >> shift) & maxVal;
        }
        const g = bitDepth === 16 ? sample >> 8 : Math.round((sample / maxVal) * 255);
        const d = outRow + x * 4;
        rgba[d] = g;
        rgba[d + 1] = g;
        rgba[d + 2] = g;
        rgba[d + 3] = sample === trnsGray ? 0 : 255;
      }
    } else if (colorType === 3 && palette) {
      const mask = (1 << bitDepth) - 1;
      for (let x = 0; x < width; x++) {
        const bitPos = x * bitDepth;
        const byte = curr[bitPos >> 3] ?? 0;
        const shift = 8 - bitDepth - (bitPos & 7);
        const idx = bitDepth === 8 ? (curr[x] ?? 0) : (byte >> shift) & mask;
        if (idx * 3 + 2 >= palette.length) return null;
        const d = outRow + x * 4;
        rgba[d] = palette[idx * 3] ?? 0;
        rgba[d + 1] = palette[idx * 3 + 1] ?? 0;
        rgba[d + 2] = palette[idx * 3 + 2] ?? 0;
        rgba[d + 3] = trns && idx < trns.length ? (trns[idx] ?? 255) : 255;
      }
    }
    prev.set(curr);
  }

  const decoded: RasterRgba = { width, height, rgba };
  return maxDim && maxDim > 0 ? downscaleRgba(decoded, maxDim) : decoded;
}
