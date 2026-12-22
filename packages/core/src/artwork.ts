// ---------------------------------------------------------------------------
// Pure raster artwork structural inspection & strict base64 utilities.
//
// Zero native or host-codec dependencies: verifies PNG, JPEG, and WebP
// container structure, pixel dimensions, and EOF boundaries directly from
// binary bytes so neither the renderer nor untrusted archives can spoof MIME
// types, smuggle trailing polyglot payloads, or trigger decompression bombs.
// ---------------------------------------------------------------------------

export const rasterMediaTypes = ["image/png", "image/jpeg", "image/webp"] as const;
export type RasterMediaType = (typeof rasterMediaTypes)[number];

export const MAX_ARTWORK_BYTES = 4 * 1024 * 1024; // 4 MiB raw image
export const MAX_ARTWORK_BASE64_CHARS = 5_600_000; // > ceil(4 MiB / 3) * 4
export const MAX_ARTWORK_DIMENSION = 10_000;
export const MAX_ARTWORK_PIXELS = 40_000_000;
export const MAX_PROJECT_ASSETS = 100;
export const MAX_PROJECT_ARTWORK_BYTES = 10 * 1024 * 1024; // fits 16 MiB RPC frame after base64

export interface RasterInfo {
  mediaType: RasterMediaType;
  widthPx: number;
  heightPx: number;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function validDimensions(widthPx: number, heightPx: number): boolean {
  return (
    Number.isInteger(widthPx) &&
    Number.isInteger(heightPx) &&
    widthPx >= 1 &&
    heightPx >= 1 &&
    widthPx <= MAX_ARTWORK_DIMENSION &&
    heightPx <= MAX_ARTWORK_DIMENSION &&
    widthPx * heightPx <= MAX_ARTWORK_PIXELS
  );
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readUint24LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8) | ((bytes[offset + 2] ?? 0) << 16);
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[offset + i] ?? 0);
  return out;
}

function inspectPng(bytes: Uint8Array): RasterInfo | null {
  if (bytes.length < 45) return null;
  for (let i = 0; i < PNG_SIG.length; i++) {
    if (bytes[i] !== PNG_SIG[i]) return null;
  }
  // IHDR must be the very first chunk with length 13.
  if (readUint32BE(bytes, 8) !== 13 || asciiAt(bytes, 12, 4) !== "IHDR") return null;
  const widthPx = readUint32BE(bytes, 16);
  const heightPx = readUint32BE(bytes, 20);
  const bitDepth = bytes[24] ?? 0;
  const colorType = bytes[25] ?? 0;
  const compression = bytes[26] ?? 0;
  const filter = bytes[27] ?? 0;
  const interlace = bytes[28] ?? 0;
  const validBitDepths: Record<number, number[]> = {
    0: [1, 2, 4, 8, 16],
    2: [8, 16],
    3: [1, 2, 4, 8],
    4: [8, 16],
    6: [8, 16],
  };
  if (!validBitDepths[colorType]?.includes(bitDepth)) return null;
  if (compression !== 0 || filter !== 0 || (interlace !== 0 && interlace !== 1)) return null;
  if (!validDimensions(widthPx, heightPx)) return null;
  // Walk chunks to verify at least one IDAT and a clean IEND at exact EOF (blocks trailing polyglots).
  let offset = 8;
  let chunks = 0;
  let sawIdat = false;
  let sawIend = false;
  while (offset + 12 <= bytes.length && chunks < 4096) {
    chunks++;
    const length = readUint32BE(bytes, offset);
    const type = asciiAt(bytes, offset + 4, 4);
    const next = offset + 12 + length;
    if (next > bytes.length) return null;
    if (type === "IDAT") sawIdat = true;
    else if (type === "IEND") {
      if (length !== 0 || next !== bytes.length) return null;
      sawIend = true;
      break;
    }
    offset = next;
  }
  if (!sawIdat || !sawIend) return null;
  return { mediaType: "image/png", widthPx, heightPx };
}

function isSofMarker(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

function inspectJpeg(bytes: Uint8Array): RasterInfo | null {
  if (bytes.length < 16 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;
  // Require clean EOI (FF D9) at EOF, rejecting truncated streams and trailing polyglot payloads.
  if (bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) return null;
  let offset = 2;
  let segments = 0;
  let found: RasterInfo | null = null;
  while (offset + 1 < bytes.length && segments < 2048) {
    segments++;
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) return null;
    const marker = bytes[offset++] ?? 0;
    // Standalone markers without a length field.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    // EOI before any scan data means no image payload.
    if (marker === 0xd9) return null;
    if (offset + 2 > bytes.length) return null;
    const length = readUint16BE(bytes, offset);
    if (length < 2 || offset + length > bytes.length) return null;
    if (marker === 0xda) {
      // SOS reached: require a valid SOF before SOS and entropy-coded scan bytes before EOI.
      if (!found || offset + length >= bytes.length - 2) return null;
      return found;
    }
    if (isSofMarker(marker) && !found) {
      if (length < 8) return null;
      const precision = bytes[offset + 2] ?? 0;
      const heightPx = readUint16BE(bytes, offset + 3);
      const widthPx = readUint16BE(bytes, offset + 5);
      const components = bytes[offset + 7] ?? 0;
      if (
        (precision !== 8 && precision !== 12) ||
        (components !== 1 && components !== 3 && components !== 4)
      )
        return null;
      if (!validDimensions(widthPx, heightPx)) return null;
      found = { mediaType: "image/jpeg", widthPx, heightPx };
    }
    offset += length;
  }
  return null;
}

function inspectWebp(bytes: Uint8Array): RasterInfo | null {
  if (bytes.length < 26) return null;
  if (asciiAt(bytes, 0, 4) !== "RIFF" || asciiAt(bytes, 8, 4) !== "WEBP") return null;
  const riffSize = readUint32LE(bytes, 4);
  // Require exact RIFF container length to reject truncated files and trailing polyglots.
  if (riffSize < 18 || riffSize + 8 !== bytes.length) return null;
  const chunk = asciiAt(bytes, 12, 4);
  const chunkSize = readUint32LE(bytes, 16);
  if (20 + chunkSize > bytes.length) return null;
  if (chunk === "VP8 ") {
    if (bytes.length < 30 || chunkSize < 10) return null;
    // Frame tag bit 0 must be 0 for a keyframe; start code 9D 01 2A precedes width/height.
    if (((bytes[20] ?? 1) & 1) !== 0) return null;
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    const widthPx = readUint16LE(bytes, 26) & 0x3fff;
    const heightPx = readUint16LE(bytes, 28) & 0x3fff;
    if (!validDimensions(widthPx, heightPx)) return null;
    return { mediaType: "image/webp", widthPx, heightPx };
  }
  if (chunk === "VP8L") {
    if (chunkSize < 5 || bytes[20] !== 0x2f) return null;
    const bits = readUint32LE(bytes, 21);
    const widthPx = (bits & 0x3fff) + 1;
    const heightPx = ((bits >>> 14) & 0x3fff) + 1;
    if (!validDimensions(widthPx, heightPx)) return null;
    return { mediaType: "image/webp", widthPx, heightPx };
  }
  if (chunk === "VP8X") {
    if (bytes.length < 30 || chunkSize !== 10) return null;
    const widthPx = readUint24LE(bytes, 24) + 1;
    const heightPx = readUint24LE(bytes, 27) + 1;
    if (!validDimensions(widthPx, heightPx)) return null;
    return { mediaType: "image/webp", widthPx, heightPx };
  }
  return null;
}

/**
 * Verifies PNG, JPEG, or WebP container structure, pixel dimensions, and EOF
 * bounds directly from binary bytes. Returns `null` on invalid or bomb input.
 */
export function inspectRaster(bytes: Uint8Array): RasterInfo | null {
  if (bytes.length === 0 || bytes.length > MAX_ARTWORK_BYTES) return null;
  return inspectPng(bytes) ?? inspectJpeg(bytes) ?? inspectWebp(bytes);
}

const STRICT_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function decodedBase64Length(input: string): number {
  if (!input || input.length % 4 !== 0) return -1;
  const padding = input.endsWith("==") ? 2 : input.endsWith("=") ? 1 : 0;
  return (input.length / 4) * 3 - padding;
}

/**
 * Decodes strict standard base64 without whitespace, enforcing `maxBytes`
 * before decoding so oversized payloads fail closed early.
 */
export function decodeBase64Bytes(input: string, maxBytes = MAX_ARTWORK_BYTES): Uint8Array {
  const decodedLength = decodedBase64Length(input);
  if (decodedLength <= 0) throw new Error("Invalid base64 artwork data.");
  if (decodedLength > maxBytes) {
    const label =
      maxBytes >= 1024 * 1024 ? `${Math.round(maxBytes / (1024 * 1024))} MiB` : `${maxBytes} bytes`;
    throw new Error(`Artwork exceeds the ${label} limit.`);
  }
  if (!STRICT_BASE64.test(input)) throw new Error("Invalid base64 artwork data.");
  const raw = atob(input);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Encodes raw bytes to standard base64 in chunks (safe in both Bun and browsers). */
export function encodeBase64Bytes(bytes: Uint8Array): string {
  const parts: string[] = [];
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    let binary = "";
    for (let i = 0; i < slice.length; i++) binary += String.fromCharCode(slice[i] ?? 0);
    parts.push(binary);
  }
  return btoa(parts.join(""));
}
