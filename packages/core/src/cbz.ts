import type { Spread } from "./layout";
import type { Snapshot } from "./protocol";

// ---------------------------------------------------------------------------
// Deterministic illustrated comic archive (.cbz) publisher.
//
// Pure and deterministic: for a given snapshot and options every function
// below returns the same bytes. Nothing here reads the clock, the network or
// the file system, and nothing mutates its input. The archive is a zero-
// dependency STORE (compression method 0) ZIP containing a ComicRack
// ComicInfo.xml plus pure-TypeScript PNG page renderings, so the same
// snapshot always yields byte-identical output in Bun and the browser alike.
// ---------------------------------------------------------------------------

export type CbzOptions = {
  author?: string;
  series?: string;
  volume?: number;
  summary?: string;
};

// ---------------------------------------------------------------------------
// XML 1.0 safety
// ---------------------------------------------------------------------------

/** Strips XML 1.0-invalid C0 control characters (keeps \t and \n) before
 *  escaping `&`, `<`, `>`, `"` and `'`. */
function escapeXml(value: string): string {
  let clean = "";
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a) continue;
    clean += value[index] ?? "";
  }
  return clean
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ---------------------------------------------------------------------------
// Timestamps
// ---------------------------------------------------------------------------

function dosDateTime(ms: number): { time: number; date: number } {
  const date = new Date(ms);
  const year = Math.max(1980, Math.min(2099, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const time =
    (date.getUTCHours() << 11) |
    (date.getUTCMinutes() << 5) |
    (Math.floor(date.getUTCSeconds() / 2) & 0x1f);
  const dosDate = ((year - 1980) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { time, date: dosDate };
}

// ---------------------------------------------------------------------------
// IEEE 802.3 CRC-32
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let value = n;
    for (let bit = 0; bit < 8; bit++) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32Range(data: Uint8Array, start: number, end: number): number {
  let crc = 0xffffffff;
  for (let index = start; index < end; index++) {
    crc = (CRC_TABLE[(crc ^ (data[index] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function crc32(data: Uint8Array): number {
  return crc32Range(data, 0, data.length);
}

// ---------------------------------------------------------------------------
// Minimal deterministic ZIP (STORE / method 0) writer
// ---------------------------------------------------------------------------

interface ZipEntry {
  name: string;
  data: Uint8Array;
}

function buildZip(entries: ZipEntry[], dos: { time: number; date: number }): Uint8Array {
  const prepared = entries.map((entry) => {
    const name = new TextEncoder().encode(entry.name);
    const data = entry.data;
    return { name, data, crc: crc32(data), size: data.length };
  });

  let localTotal = 0;
  let centralTotal = 0;
  for (const item of prepared) {
    localTotal += 30 + item.name.length + item.size;
    centralTotal += 46 + item.name.length;
  }
  const total = localTotal + centralTotal + 22;
  if (total > 0xffffffff) throw new Error("CBZ archive exceeds 4 GiB ZIP32 limit.");
  const buffer = new Uint8Array(total);
  const view = new DataView(buffer.buffer);
  let cursor = 0;
  const offsets: number[] = [];

  for (const item of prepared) {
    offsets.push(cursor);
    view.setUint32(cursor, 0x04034b50, true);
    view.setUint16(cursor + 4, 20, true);
    view.setUint16(cursor + 6, 0, true);
    view.setUint16(cursor + 8, 0, true);
    view.setUint16(cursor + 10, dos.time, true);
    view.setUint16(cursor + 12, dos.date, true);
    view.setUint32(cursor + 14, item.crc, true);
    view.setUint32(cursor + 18, item.size, true);
    view.setUint32(cursor + 22, item.size, true);
    view.setUint16(cursor + 26, item.name.length, true);
    view.setUint16(cursor + 28, 0, true);
    cursor += 30;
    buffer.set(item.name, cursor);
    cursor += item.name.length;
    buffer.set(item.data, cursor);
    cursor += item.size;
  }

  const centralOffset = cursor;
  for (const [index, item] of prepared.entries()) {
    view.setUint32(cursor, 0x02014b50, true);
    view.setUint16(cursor + 4, 20, true);
    view.setUint16(cursor + 6, 20, true);
    view.setUint16(cursor + 8, 0, true);
    view.setUint16(cursor + 10, 0, true);
    view.setUint16(cursor + 12, dos.time, true);
    view.setUint16(cursor + 14, dos.date, true);
    view.setUint32(cursor + 16, item.crc, true);
    view.setUint32(cursor + 20, item.size, true);
    view.setUint32(cursor + 24, item.size, true);
    view.setUint16(cursor + 28, item.name.length, true);
    view.setUint16(cursor + 30, 0, true);
    view.setUint16(cursor + 32, 0, true);
    view.setUint16(cursor + 34, 0, true);
    view.setUint16(cursor + 36, 0, true);
    view.setUint32(cursor + 38, 0, true);
    view.setUint32(cursor + 42, offsets[index] ?? 0, true);
    cursor += 46;
    buffer.set(item.name, cursor);
    cursor += item.name.length;
  }
  const centralSize = cursor - centralOffset;

  view.setUint32(cursor, 0x06054b50, true);
  view.setUint16(cursor + 4, 0, true);
  view.setUint16(cursor + 6, 0, true);
  view.setUint16(cursor + 8, prepared.length, true);
  view.setUint16(cursor + 10, prepared.length, true);
  view.setUint32(cursor + 12, centralSize, true);
  view.setUint32(cursor + 16, centralOffset, true);
  view.setUint16(cursor + 20, 0, true);

  return buffer;
}

const encode = (value: string): Uint8Array => new TextEncoder().encode(value);

// ---------------------------------------------------------------------------
// Minimal embedded 5x7 ASCII bitmap font
// ---------------------------------------------------------------------------
//
// Each glyph is five column bytes; the least significant bit is the top row.
// Characters outside printable ASCII fall back to a hollow box glyph so any
// title still renders without corrupting the image.

const FONT_5X7: readonly (readonly number[])[] = [
  [0x00, 0x00, 0x00, 0x00, 0x00], // ' '
  [0x00, 0x00, 0x5f, 0x00, 0x00], // '!'
  [0x00, 0x07, 0x00, 0x07, 0x00], // '"'
  [0x14, 0x7f, 0x14, 0x7f, 0x14], // '#'
  [0x24, 0x2a, 0x7f, 0x2a, 0x12], // '$'
  [0x23, 0x13, 0x08, 0x64, 0x62], // '%'
  [0x36, 0x49, 0x55, 0x22, 0x50], // '&'
  [0x00, 0x05, 0x03, 0x00, 0x00], // '''
  [0x00, 0x1c, 0x22, 0x41, 0x00], // '('
  [0x00, 0x41, 0x22, 0x1c, 0x00], // ')'
  [0x14, 0x08, 0x3e, 0x08, 0x14], // '*'
  [0x08, 0x08, 0x3e, 0x08, 0x08], // '+'
  [0x00, 0x50, 0x30, 0x00, 0x00], // ','
  [0x08, 0x08, 0x08, 0x08, 0x08], // '-'
  [0x00, 0x60, 0x60, 0x00, 0x00], // '.'
  [0x20, 0x10, 0x08, 0x04, 0x02], // '/'
  [0x3e, 0x51, 0x49, 0x45, 0x3e], // '0'
  [0x00, 0x42, 0x7f, 0x40, 0x00], // '1'
  [0x42, 0x61, 0x51, 0x49, 0x46], // '2'
  [0x21, 0x41, 0x45, 0x4b, 0x31], // '3'
  [0x18, 0x14, 0x12, 0x7f, 0x10], // '4'
  [0x27, 0x45, 0x45, 0x45, 0x39], // '5'
  [0x3c, 0x4a, 0x49, 0x49, 0x30], // '6'
  [0x01, 0x71, 0x09, 0x05, 0x03], // '7'
  [0x36, 0x49, 0x49, 0x49, 0x36], // '8'
  [0x06, 0x49, 0x49, 0x29, 0x1e], // '9'
  [0x00, 0x36, 0x36, 0x00, 0x00], // ':'
  [0x00, 0x56, 0x36, 0x00, 0x00], // ';'
  [0x00, 0x08, 0x14, 0x22, 0x41], // '<'
  [0x14, 0x14, 0x14, 0x14, 0x14], // '='
  [0x41, 0x22, 0x14, 0x08, 0x00], // '>'
  [0x02, 0x01, 0x51, 0x09, 0x06], // '?'
  [0x32, 0x49, 0x79, 0x41, 0x3e], // '@'
  [0x7e, 0x11, 0x11, 0x11, 0x7e], // 'A'
  [0x7f, 0x49, 0x49, 0x49, 0x36], // 'B'
  [0x3e, 0x41, 0x41, 0x41, 0x22], // 'C'
  [0x7f, 0x41, 0x41, 0x22, 0x1c], // 'D'
  [0x7f, 0x49, 0x49, 0x49, 0x41], // 'E'
  [0x7f, 0x09, 0x09, 0x09, 0x01], // 'F'
  [0x3e, 0x41, 0x41, 0x51, 0x32], // 'G'
  [0x7f, 0x08, 0x08, 0x08, 0x7f], // 'H'
  [0x00, 0x41, 0x7f, 0x41, 0x00], // 'I'
  [0x20, 0x40, 0x41, 0x3f, 0x01], // 'J'
  [0x7f, 0x08, 0x14, 0x22, 0x41], // 'K'
  [0x7f, 0x40, 0x40, 0x40, 0x40], // 'L'
  [0x7f, 0x02, 0x04, 0x02, 0x7f], // 'M'
  [0x7f, 0x04, 0x08, 0x10, 0x7f], // 'N'
  [0x3e, 0x41, 0x41, 0x41, 0x3e], // 'O'
  [0x7f, 0x09, 0x09, 0x09, 0x06], // 'P'
  [0x3e, 0x41, 0x51, 0x21, 0x5e], // 'Q'
  [0x7f, 0x09, 0x19, 0x29, 0x46], // 'R'
  [0x46, 0x49, 0x49, 0x49, 0x31], // 'S'
  [0x01, 0x01, 0x7f, 0x01, 0x01], // 'T'
  [0x3f, 0x40, 0x40, 0x40, 0x3f], // 'U'
  [0x1f, 0x20, 0x40, 0x20, 0x1f], // 'V'
  [0x7f, 0x20, 0x18, 0x20, 0x7f], // 'W'
  [0x63, 0x14, 0x08, 0x14, 0x63], // 'X'
  [0x03, 0x04, 0x78, 0x04, 0x03], // 'Y'
  [0x61, 0x51, 0x49, 0x45, 0x43], // 'Z'
  [0x00, 0x00, 0x7f, 0x41, 0x41], // '['
  [0x02, 0x04, 0x08, 0x10, 0x20], // '\\'
  [0x41, 0x41, 0x7f, 0x00, 0x00], // ']'
  [0x04, 0x02, 0x01, 0x02, 0x04], // '^'
  [0x40, 0x40, 0x40, 0x40, 0x40], // '_'
  [0x00, 0x01, 0x02, 0x04, 0x00], // '`'
  [0x20, 0x54, 0x54, 0x54, 0x78], // 'a'
  [0x7f, 0x48, 0x44, 0x44, 0x38], // 'b'
  [0x38, 0x44, 0x44, 0x44, 0x20], // 'c'
  [0x38, 0x44, 0x44, 0x48, 0x7f], // 'd'
  [0x38, 0x54, 0x54, 0x54, 0x18], // 'e'
  [0x08, 0x7e, 0x09, 0x01, 0x02], // 'f'
  [0x0c, 0x52, 0x52, 0x4a, 0x3c], // 'g'
  [0x7f, 0x08, 0x04, 0x04, 0x78], // 'h'
  [0x00, 0x44, 0x7d, 0x40, 0x00], // 'i'
  [0x20, 0x40, 0x44, 0x3d, 0x00], // 'j'
  [0x7f, 0x10, 0x28, 0x44, 0x00], // 'k'
  [0x00, 0x41, 0x7f, 0x40, 0x00], // 'l'
  [0x7c, 0x04, 0x18, 0x04, 0x78], // 'm'
  [0x7c, 0x08, 0x04, 0x04, 0x78], // 'n'
  [0x38, 0x44, 0x44, 0x44, 0x38], // 'o'
  [0x7c, 0x14, 0x14, 0x14, 0x08], // 'p'
  [0x08, 0x14, 0x14, 0x18, 0x7c], // 'q'
  [0x7c, 0x08, 0x04, 0x04, 0x08], // 'r'
  [0x48, 0x54, 0x54, 0x54, 0x20], // 's'
  [0x04, 0x3f, 0x44, 0x40, 0x20], // 't'
  [0x3c, 0x40, 0x40, 0x20, 0x7c], // 'u'
  [0x1c, 0x20, 0x40, 0x20, 0x1c], // 'v'
  [0x3c, 0x40, 0x30, 0x40, 0x3c], // 'w'
  [0x44, 0x28, 0x10, 0x28, 0x44], // 'x'
  [0x0c, 0x50, 0x50, 0x50, 0x3c], // 'y'
  [0x44, 0x64, 0x54, 0x4c, 0x44], // 'z'
  [0x00, 0x08, 0x36, 0x41, 0x00], // '{'
  [0x00, 0x00, 0x7f, 0x00, 0x00], // '|'
  [0x00, 0x41, 0x36, 0x08, 0x00], // '}'
  [0x02, 0x01, 0x02, 0x04, 0x02], // '~'
];

const FALLBACK_GLYPH: readonly number[] = [0x7f, 0x41, 0x41, 0x41, 0x7f];

function glyphFor(ch: string): readonly number[] {
  const code = ch.charCodeAt(0);
  if (code >= 0x20 && code <= 0x7e) return FONT_5X7[code - 0x20] ?? FALLBACK_GLYPH;
  return FALLBACK_GLYPH;
}

// ---------------------------------------------------------------------------
// Warm archival palette and tiny RGB raster canvas
// ---------------------------------------------------------------------------

type Rgb = readonly [number, number, number];

const COVER_PAPER: Rgb = [0xfa, 0xf7, 0xf0]; // warm archival cream #faf7f0
const PAGE_PAPER: Rgb = [0xf7, 0xf3, 0xea]; // spread page paper
const INK: Rgb = [0x2b, 0x26, 0x22]; // crisp dark ink
const TERRACOTTA: Rgb = [0xc9, 0x6f, 0x4a]; // accent band and lettering outline
const TAUPE: Rgb = [0x8a, 0x80, 0x70]; // muted guide lines
const PANEL_FILL: Rgb = [0xff, 0xfd, 0xf8]; // warm white art area
const BUBBLE_FILL: Rgb = [0xf5, 0xe9, 0xd4]; // cream speech bubble fill
const GUTTER_SHADOW: Rgb = [0xa4, 0x9a, 0x88]; // spine gutter shading

const COVER_WIDTH = 480;
const COVER_HEIGHT = 640;
const SINGLE_WIDTH = 480;
const SINGLE_HEIGHT = 640;
const DOUBLE_WIDTH = 640;
const DOUBLE_HEIGHT = 440;
const SPREAD_HEADER_HEIGHT = 24;
const VIEW_PADDING = 4;

function mix(from: Rgb, to: Rgb, t: number): Rgb {
  const clamped = Math.max(0, Math.min(1, t));
  return [
    Math.round(from[0] + (to[0] - from[0]) * clamped),
    Math.round(from[1] + (to[1] - from[1]) * clamped),
    Math.round(from[2] + (to[2] - from[2]) * clamped),
  ];
}

class PageCanvas {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;

  constructor(width: number, height: number, background: Rgb) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint8Array(width * height * 3);
    this.fillRect(0, 0, width, height, background);
  }

  fillRect(x: number, y: number, w: number, h: number, color: Rgb): void {
    const left = Math.max(0, Math.round(x));
    const top = Math.max(0, Math.round(y));
    const right = Math.min(this.width, Math.round(x + w));
    const bottom = Math.min(this.height, Math.round(y + h));
    if (right <= left || bottom <= top) return;
    const row = new Uint8Array((right - left) * 3);
    for (let index = 0; index < row.length; index += 3) {
      row[index] = color[0];
      row[index + 1] = color[1];
      row[index + 2] = color[2];
    }
    for (let yy = top; yy < bottom; yy++) this.pixels.set(row, (yy * this.width + left) * 3);
  }

  strokeRect(x: number, y: number, w: number, h: number, thickness: number, color: Rgb): void {
    const left = Math.round(x);
    const top = Math.round(y);
    const width = Math.round(w);
    const height = Math.round(h);
    this.fillRect(left, top, width, thickness, color);
    this.fillRect(left, top + height - thickness, width, thickness, color);
    this.fillRect(left, top + thickness, thickness, height - thickness * 2, color);
    this.fillRect(left + width - thickness, top + thickness, thickness, height - thickness * 2, color);
  }

  set(x: number, y: number, color: Rgb): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const index = (y * this.width + x) * 3;
    this.pixels[index] = color[0];
    this.pixels[index + 1] = color[1];
    this.pixels[index + 2] = color[2];
  }

  dashRect(x: number, y: number, w: number, h: number, color: Rgb): void {
    const left = Math.round(x);
    const top = Math.round(y);
    const right = left + Math.round(w) - 1;
    const bottom = top + Math.round(h) - 1;
    if (right < left || bottom < top) return;
    for (let i = left; i <= right; i++) {
      if (i % 8 < 5) {
        this.set(i, top, color);
        this.set(i, bottom, color);
      }
    }
    for (let j = top; j <= bottom; j++) {
      if (j % 8 < 5) {
        this.set(left, j, color);
        this.set(right, j, color);
      }
    }
  }

  textWidth(text: string, scale: number): number {
    return text.length === 0 ? 0 : text.length * 6 * scale - scale;
  }

  drawText(x: number, y: number, text: string, color: Rgb, scale: number): void {
    const top = Math.round(y);
    let penX = Math.round(x);
    for (const ch of text) {
      const glyph = glyphFor(ch);
      for (let col = 0; col < 5; col++) {
        const bits = glyph[col] ?? 0;
        for (let row = 0; row < 7; row++) {
          if ((bits & (1 << row)) === 0) continue;
          this.fillRect(penX + col * scale, top + row * scale, scale, scale, color);
        }
      }
      penX += 6 * scale;
    }
  }

  drawTextCentered(y: number, text: string, color: Rgb, scale: number): void {
    this.drawText(Math.round((this.width - this.textWidth(text, scale)) / 2), y, text, color, scale);
  }
}

// ---------------------------------------------------------------------------
// Pure TypeScript PNG encoder (8-bit RGB, stored deflate)
// ---------------------------------------------------------------------------

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IHDR_TYPE = new Uint8Array([0x49, 0x48, 0x44, 0x52]);
const IDAT_TYPE = new Uint8Array([0x49, 0x44, 0x41, 0x54]);
const IEND_TYPE = new Uint8Array([0x49, 0x45, 0x4e, 0x44]);
const MAX_STORED_BLOCK = 65535;
const ADLER_NMAX = 5552; // largest block that cannot overflow the Adler accumulators

function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  let index = 0;
  while (index < data.length) {
    const block = Math.min(ADLER_NMAX, data.length - index);
    for (let offset = 0; offset < block; offset++) {
      a += data[index + offset] ?? 0;
      b += a;
    }
    a %= 65521;
    b %= 65521;
    index += block;
  }
  return ((b << 16) | a) >>> 0;
}

function encodePng(canvas: PageCanvas): Uint8Array {
  const width = canvas.width;
  const height = canvas.height;
  const stride = width * 3;
  const rawLength = height * (stride + 1);
  const blocks = Math.ceil(rawLength / MAX_STORED_BLOCK);
  const idatLength = 2 + blocks * 5 + rawLength + 4;
  const total = PNG_SIGNATURE.length + 25 + idatLength + 12 + 12;
  const buffer = new Uint8Array(total);
  const view = new DataView(buffer.buffer);

  buffer.set(PNG_SIGNATURE, 0);
  let cursor = PNG_SIGNATURE.length;

  // IHDR: 8-bit RGB (color type 2), no interlacing.
  view.setUint32(cursor, 13);
  buffer.set(IHDR_TYPE, cursor + 4);
  view.setUint32(cursor + 8, width);
  view.setUint32(cursor + 12, height);
  buffer[cursor + 16] = 8; // bit depth
  buffer[cursor + 17] = 2; // color type: truecolor RGB
  buffer[cursor + 18] = 0; // compression: deflate
  buffer[cursor + 19] = 0; // filter: adaptive
  buffer[cursor + 20] = 0; // interlace: none
  view.setUint32(cursor + 21, crc32Range(buffer, cursor + 4, cursor + 21));
  cursor += 25;

  // Raw scanlines: one filter byte 0 per row followed by width * 3 samples.
  const raw = new Uint8Array(rawLength);
  for (let row = 0; row < height; row++) {
    raw.set(canvas.pixels.subarray(row * stride, (row + 1) * stride), row * (stride + 1) + 1);
  }

  // IDAT: zlib stream 0x78 0x01 with RFC 1951 stored (BTYPE 00) blocks.
  view.setUint32(cursor, idatLength);
  buffer.set(IDAT_TYPE, cursor + 4);
  const body = cursor + 8;
  buffer[body] = 0x78;
  buffer[body + 1] = 0x01;
  let out = body + 2;
  let rawPos = 0;
  let remaining = rawLength;
  while (remaining > 0) {
    const len = Math.min(MAX_STORED_BLOCK, remaining);
    remaining -= len;
    buffer[out] = remaining === 0 ? 1 : 0;
    view.setUint16(out + 1, len, true);
    view.setUint16(out + 3, ~len & 0xffff, true);
    buffer.set(raw.subarray(rawPos, rawPos + len), out + 5);
    out += 5 + len;
    rawPos += len;
  }
  view.setUint32(out, adler32(raw));
  out += 4;
  view.setUint32(body + idatLength, crc32Range(buffer, cursor + 4, body + idatLength));
  cursor += 12 + idatLength;

  // IEND terminates the stream cleanly.
  view.setUint32(cursor, 0);
  buffer.set(IEND_TYPE, cursor + 4);
  view.setUint32(cursor + 8, crc32Range(buffer, cursor + 4, cursor + 8));
  cursor += 12;

  return buffer.subarray(0, cursor);
}

// ---------------------------------------------------------------------------
// Cover page
// ---------------------------------------------------------------------------

function wrapLines(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter((item) => item.length > 0);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    let piece = word;
    while (piece.length > maxChars) {
      if (current.length > 0) {
        lines.push(current);
        current = "";
      }
      lines.push(piece.slice(0, maxChars));
      piece = piece.slice(maxChars);
    }
    if (current.length === 0) current = piece;
    else if (current.length + 1 + piece.length <= maxChars) current += ` ${piece}`;
    else {
      lines.push(current);
      current = piece;
    }
  }
  if (current.length > 0) lines.push(current);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  const last = kept[kept.length - 1] ?? "";
  kept[kept.length - 1] = `${last.slice(0, Math.max(0, last.length - 3))}...`;
  return kept;
}

function renderCover(book: Snapshot, spreadCount: number): PageCanvas {
  const canvas = new PageCanvas(COVER_WIDTH, COVER_HEIGHT, COVER_PAPER);
  canvas.strokeRect(14, 14, 452, 612, 4, INK);
  canvas.strokeRect(26, 26, 428, 588, 1, TAUPE);
  canvas.drawTextCentered(44, "BOOKBIND ARCHIVE", TAUPE, 1);

  let y = 120;
  for (const line of wrapLines(book.project.title, 22, 10)) {
    canvas.drawTextCentered(y, line, INK, 3);
    y += 26;
  }
  const bandY = Math.min(500, y + 10);
  canvas.fillRect(90, bandY, 300, 8, TERRACOTTA);
  const meta = `${book.project.format.toUpperCase()} | ${spreadCount} ${spreadCount === 1 ? "SPREAD" : "SPREADS"}`;
  canvas.drawTextCentered(bandY + 24, meta, INK, 2);
  canvas.drawTextCentered(578, "COVER", TAUPE, 1);
  return canvas;
}

// ---------------------------------------------------------------------------
// Spread pages
// ---------------------------------------------------------------------------

function spreadPageSize(pages: Spread["page"]["pages"]): { width: number; height: number } {
  return pages === "double"
    ? { width: DOUBLE_WIDTH, height: DOUBLE_HEIGHT }
    : { width: SINGLE_WIDTH, height: SINGLE_HEIGHT };
}

function drawBadge(
  canvas: PageCanvas,
  x: number,
  y: number,
  label: string,
  background: Rgb,
  digit: Rgb,
): void {
  canvas.fillRect(x, y, 6 * label.length + 5, 11, background);
  canvas.drawText(x + 3, y + 2, label, digit, 1);
}

function renderSpreadPage(spread: Spread, ordinal: number): PageCanvas {
  const size = spreadPageSize(spread.page.pages);
  const canvas = new PageCanvas(size.width, size.height, PAGE_PAPER);

  // Header: "#NN <Title>" truncated to the canvas width.
  const heading = `#${String(ordinal).padStart(2, "0")} ${spread.title}`;
  const maxChars = Math.floor((size.width - 12) / 12);
  canvas.drawText(
    6,
    5,
    heading.length > maxChars ? `${heading.slice(0, Math.max(0, maxChars - 3))}...` : heading,
    INK,
    2,
  );

  // Map the page bleed box (trim plus bleed) into the viewport below the
  // header, preserving the trim aspect ratio from the spread geometry.
  const page = spread.page;
  const bleedWidth = page.trim.width + page.bleed.left + page.bleed.right;
  const bleedHeight = page.trim.height + page.bleed.top + page.bleed.bottom;
  const viewHeight = size.height - SPREAD_HEADER_HEIGHT;
  const scale = Math.min(
    (size.width - VIEW_PADDING * 2) / bleedWidth,
    (viewHeight - VIEW_PADDING * 2) / bleedHeight,
  );
  const originX = (size.width - bleedWidth * scale) / 2;
  const originY = SPREAD_HEADER_HEIGHT + (viewHeight - bleedHeight * scale) / 2;
  const px = (x: number): number => Math.round(originX + (page.bleed.left + x) * scale);
  const py = (y: number): number => Math.round(originY + (page.bleed.top + y) * scale);

  // Spine gutter shading for double spreads.
  if (page.pages === "double" && page.gutter > 0) {
    const left = px(page.trim.width / 2 - page.gutter / 2);
    const right = px(page.trim.width / 2 + page.gutter / 2);
    const top = py(0);
    const bottom = py(page.trim.height);
    const center = (left + right) / 2;
    const half = Math.max(1, (right - left) / 2);
    for (let x = Math.min(left, right); x <= Math.max(left, right); x++) {
      canvas.fillRect(
        x,
        top,
        1,
        bottom - top,
        mix(GUTTER_SHADOW, PAGE_PAPER, Math.abs(x - center) / half),
      );
    }
  }

  // Panels: warm white art areas with crisp ink outlines.
  for (const item of spread.panels) {
    const x = px(item.bounds.x);
    const y = py(item.bounds.y);
    const width = px(item.bounds.x + item.bounds.width) - x;
    const height = py(item.bounds.y + item.bounds.height) - y;
    canvas.fillRect(x, y, width, height, PANEL_FILL);
    canvas.strokeRect(x, y, width, height, 2, INK);
  }

  // Lettering: cream speech-bubble boxes with terracotta outlines.
  for (const item of spread.lettering) {
    const x = px(item.bounds.x);
    const y = py(item.bounds.y);
    const width = px(item.bounds.x + item.bounds.width) - x;
    const height = py(item.bounds.y + item.bounds.height) - y;
    canvas.fillRect(x, y, width, height, BUBBLE_FILL);
    canvas.strokeRect(x, y, width, height, 2, TERRACOTTA);
  }

  // Trim, bleed and safe-margin guides.
  const trimX = px(0);
  const trimY = py(0);
  const trimWidth = px(page.trim.width) - trimX;
  const trimHeight = py(page.trim.height) - trimY;
  canvas.strokeRect(trimX, trimY, trimWidth, trimHeight, 2, INK);
  if (page.bleed.top > 0 || page.bleed.right > 0 || page.bleed.bottom > 0 || page.bleed.left > 0) {
    const bleedX = px(-page.bleed.left);
    const bleedY = py(-page.bleed.top);
    canvas.strokeRect(
      bleedX,
      bleedY,
      px(page.trim.width + page.bleed.right) - bleedX,
      py(page.trim.height + page.bleed.bottom) - bleedY,
      1,
      TAUPE,
    );
  }
  if (page.safeMargin > 0) {
    const safeX = px(page.safeMargin);
    const safeY = py(page.safeMargin);
    canvas.dashRect(
      safeX,
      safeY,
      px(page.trim.width - page.safeMargin) - safeX,
      py(page.trim.height - page.safeMargin) - safeY,
      TAUPE,
    );
  }

  // Reading-order number badges, laid over the art.
  const panelTop = new Map<string, { x: number; y: number }>();
  for (const item of spread.panels) {
    panelTop.set(item.id, { x: px(item.bounds.x), y: py(item.bounds.y) });
  }
  const letteringTop = new Map<string, { x: number; y: number }>();
  for (const item of spread.lettering) {
    letteringTop.set(item.id, { x: px(item.bounds.x), y: py(item.bounds.y) });
  }
  let panelSeq = 0;
  let letterSeq = 0;
  for (const entry of spread.readingOrder) {
    if (entry.targetType === "panel") {
      const top = panelTop.get(entry.targetId);
      if (!top) continue;
      panelSeq += 1;
      drawBadge(canvas, top.x + 2, top.y + 2, String(panelSeq), INK, BUBBLE_FILL);
    } else {
      const top = letteringTop.get(entry.targetId);
      if (!top) continue;
      letterSeq += 1;
      drawBadge(canvas, top.x + 2, top.y + 2, String(letterSeq), TERRACOTTA, BUBBLE_FILL);
    }
  }

  return canvas;
}

// ---------------------------------------------------------------------------
// ComicRack ComicInfo.xml 2.0 metadata
// ---------------------------------------------------------------------------

interface PageRecord {
  width: number;
  height: number;
  doublePage: boolean;
  cover: boolean;
}

function comicInfoXml(
  book: Snapshot,
  options: CbzOptions | undefined,
  pages: readonly PageRecord[],
  anyRtl: boolean,
): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<ComicInfo xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    `  <Title>${escapeXml(book.project.title)}</Title>`,
  ];
  if (options?.series) lines.push(`  <Series>${escapeXml(options.series)}</Series>`);
  if (options?.volume !== undefined)
    lines.push(`  <Number>${escapeXml(String(options.volume))}</Number>`);
  if (options?.summary) lines.push(`  <Summary>${escapeXml(options.summary)}</Summary>`);
  if (options?.author) lines.push(`  <Writer>${escapeXml(options.author)}</Writer>`);
  lines.push(`  <PageCount>${pages.length}</PageCount>`);
  lines.push(`  <Format>${escapeXml(book.project.format)}</Format>`);
  lines.push(`  <Manga>${anyRtl ? "YesAndRightToLeft" : "No"}</Manga>`);
  lines.push("  <Pages>");
  pages.forEach((page, index) => {
    const type = page.cover ? "FrontCover" : "Story";
    const double = page.doublePage && !page.cover ? ' DoublePage="true"' : "";
    lines.push(
      `    <Page Image="${index}" ImageSize="${page.width}x${page.height}" Type="${type}"${double}/>`,
    );
  });
  lines.push("  </Pages>");
  lines.push("</ComicInfo>");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export function bookCbz(book: Snapshot, options?: CbzOptions): Uint8Array {
  const spreads = [...(book.spreads ?? [])].sort(
    (a, b) => a.spreadNumber - b.spreadNumber || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  const pages: { name: string; png: Uint8Array; record: PageRecord }[] = [
    {
      name: "000-cover.png",
      png: encodePng(renderCover(book, spreads.length)),
      record: { width: COVER_WIDTH, height: COVER_HEIGHT, doublePage: false, cover: true },
    },
  ];
  spreads.forEach((spread, index) => {
    const size = spreadPageSize(spread.page.pages);
    pages.push({
      name: `${String(index + 1).padStart(3, "0")}-spread-${String(index + 1).padStart(2, "0")}.png`,
      png: encodePng(renderSpreadPage(spread, index + 1)),
      record: {
        width: size.width,
        height: size.height,
        doublePage: spread.page.pages === "double",
        cover: false,
      },
    });
  });

  const anyRtl = spreads.some((spread) => spread.direction === "rtl");
  const info = comicInfoXml(
    book,
    options,
    pages.map((page) => page.record),
    anyRtl,
  );
  const entries: ZipEntry[] = [{ name: "ComicInfo.xml", data: encode(info) }];
  for (const page of pages) entries.push({ name: page.name, data: page.png });
  return buildZip(entries, dosDateTime(book.project.updatedAt));
}
