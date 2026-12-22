import type { Spread } from "./layout";
import type { RasterRgba } from "./png";
import masks from "./proof-font.json";
import type { Snapshot } from "./protocol";
import {
  buildZip,
  crc32Range,
  dosDateTime,
  encode,
  escapeXml,
  type ZipEntry,
} from "./publication-files";

export type { RasterRgba };

// ---------------------------------------------------------------------------
// Deterministic illustrated comic archive (.cbz) publisher.
//
// Pure and deterministic: for a given snapshot and options (including any
// pre-decoded straight-RGBA `artworks` bitmaps) every function below returns
// the exact same bytes. Nothing here reads the clock, the network or the
// file system, and nothing mutates its input. The archive is a zero-
// dependency STORE (compression method 0) ZIP containing a ComicRack
// ComicInfo.xml plus pure-TypeScript PNG page renderings.
// ---------------------------------------------------------------------------

export type CbzOptions = {
  author?: string;
  series?: string;
  volume?: number;
  summary?: string;
  /** Optional pre-decoded straight-RGBA bitmaps keyed by contentHash (`sha256:...`). */
  artworks?: ReadonlyMap<string, RasterRgba>;
};

// Generated from our licensed Source Sans face by scripts/proof-font.ts.
// The coverage data lets the main process render without opening a renderer,
// taking filesystem paths from a book, or relying on host fonts.
const glyphs = new Map(
  Object.entries(masks).map(([char, mask]) => {
    const pixels = atob(mask);
    return [char, { width: pixels.length / 8, pixels }];
  }),
);
function textWidth(value: string, scale = 1) {
  let width = 0;
  for (const char of value) width += (glyphs.get(char)?.width ?? 7) * scale;
  return width;
}

function wrapLines(value: string, maxWidth: number) {
  const lines: string[] = [];
  for (const paragraph of value.split("\n")) {
    let current = "";
    let width = 0;
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const wordWidth = textWidth(word);
      if (current && width + textWidth(" ") + wordWidth > maxWidth) {
        lines.push(current);
        current = "";
        width = 0;
      }
      if (current) {
        current += " ";
        width += textWidth(" ");
      }
      for (const char of word) {
        const step = textWidth(char);
        if (current && width + step > maxWidth) {
          lines.push(current);
          current = "";
          width = 0;
        }
        current += char;
        width += step;
      }
    }
    lines.push(current);
  }
  return lines;
}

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

  drawText(x: number, y: number, text: string, color: Rgb, scale = 1) {
    let left = Math.round(x);
    for (const char of text) {
      const glyph = glyphs.get(char) ?? glyphs.get("?");
      if (!glyph) continue;
      const { width, pixels } = glyph;
      for (let k = 0; k < width * 16; k++) {
        const byte = pixels.charCodeAt(k >> 1);
        const opacity = (k % 2 === 0 ? byte >> 4 : byte & 15) / 15;
        if (!opacity) continue;
        const px = left + (k % width) * scale;
        const py = Math.round(y) + Math.floor(k / width) * scale;
        if (px < 0 || py < 0 || px >= this.width || py >= this.height) continue;
        const start = (py * this.width + px) * 3;
        const tint = mix(
          [this.pixels[start] ?? 255, this.pixels[start + 1] ?? 255, this.pixels[start + 2] ?? 255],
          color,
          opacity,
        );
        this.fillRect(px, py, scale, scale, tint);
      }
      left += width * scale;
    }
  }

  drawTextCentered(y: number, text: string, color: Rgb, scale: number): void {
    this.drawText(Math.round((this.width - textWidth(text, scale)) / 2), y, text, color, scale);
  }

  /** Aspect-preserving center-crop ("cover") straight-RGBA blit with per-pixel alpha compositing. */
  drawRaster(x: number, y: number, w: number, h: number, raster: RasterRgba, opacity = 1): void {
    if (
      raster.width <= 0 ||
      raster.height <= 0 ||
      raster.rgba.length < raster.width * raster.height * 4 ||
      w <= 0 ||
      h <= 0 ||
      opacity <= 0
    )
      return;
    const rx = Math.round(x);
    const ry = Math.round(y);
    const rw = Math.round(w);
    const rh = Math.round(h);
    if (rw <= 0 || rh <= 0) return;
    const left = Math.max(0, rx);
    const top = Math.max(0, ry);
    const right = Math.min(this.width, rx + rw);
    const bottom = Math.min(this.height, ry + rh);
    if (right <= left || bottom <= top) return;

    const srcAspect = raster.width / raster.height;
    const dstAspect = rw / rh;
    let cropX = 0;
    let cropY = 0;
    let cropW = raster.width;
    let cropH = raster.height;
    if (srcAspect > dstAspect) {
      cropW = raster.height * dstAspect;
      cropX = (raster.width - cropW) / 2;
    } else if (srcAspect < dstAspect) {
      cropH = raster.width / dstAspect;
      cropY = (raster.height - cropH) / 2;
    }
    const layerOpacity = Math.max(0, Math.min(1, opacity));
    for (let py = top; py < bottom; py++) {
      const sy = Math.min(
        raster.height - 1,
        Math.max(0, Math.floor(cropY + ((py - ry + 0.5) / rh) * cropH)),
      );
      const dstRow = py * this.width;
      const srcRow = sy * raster.width;
      for (let px = left; px < right; px++) {
        const sx = Math.min(
          raster.width - 1,
          Math.max(0, Math.floor(cropX + ((px - rx + 0.5) / rw) * cropW)),
        );
        const sIdx = (srcRow + sx) * 4;
        const alpha = ((raster.rgba[sIdx + 3] ?? 255) / 255) * layerOpacity;
        if (alpha <= 0) continue;
        const dIdx = (dstRow + px) * 3;
        const sr = raster.rgba[sIdx] ?? 0;
        const sg = raster.rgba[sIdx + 1] ?? 0;
        const sb = raster.rgba[sIdx + 2] ?? 0;
        if (alpha >= 1) {
          this.pixels[dIdx] = sr;
          this.pixels[dIdx + 1] = sg;
          this.pixels[dIdx + 2] = sb;
        } else {
          const inv = 1 - alpha;
          this.pixels[dIdx] = Math.round((this.pixels[dIdx] ?? 0) * inv + sr * alpha);
          this.pixels[dIdx + 1] = Math.round((this.pixels[dIdx + 1] ?? 0) * inv + sg * alpha);
          this.pixels[dIdx + 2] = Math.round((this.pixels[dIdx + 2] ?? 0) * inv + sb * alpha);
        }
      }
    }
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

function renderCover(book: Snapshot, spreadCount: number): PageCanvas {
  const canvas = new PageCanvas(COVER_WIDTH, COVER_HEIGHT, COVER_PAPER);
  canvas.strokeRect(14, 14, 452, 612, 4, INK);
  canvas.strokeRect(26, 26, 428, 588, 1, TAUPE);
  canvas.drawTextCentered(52, "STORYBOARD PROOF", TAUPE, 1);
  const title = book.project.title.replace(/\s+/g, " ");
  const scale = wrapLines(title, 190).length <= 10 ? 2 : 1;
  const lines = wrapLines(title, 380 / scale);
  let y = 282 - lines.length * scale * 8;
  for (const line of lines) {
    canvas.drawTextCentered(y, line, INK, scale);
    y += 16 * scale;
  }
  canvas.fillRect(212, y + 16, 56, 3, TERRACOTTA);
  const meta = `${book.project.format} · ${spreadCount} ${spreadCount === 1 ? "spread" : "spreads"}`;
  canvas.drawTextCentered(y + 35, meta, INK, 1);
  canvas.drawTextCentered(565, "Bookbind", TAUPE, 1);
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
  canvas.fillRect(x, y, textWidth(label) + 6, 16, background);
  canvas.drawText(x + 3, y, label, digit);
}

function pageScale(spread: Spread) {
  const size = spreadPageSize(spread.page.pages);
  const { trim, bleed } = spread.page;
  return Math.min(
    (size.width - VIEW_PADDING * 2) / (trim.width + bleed.left + bleed.right),
    (size.height - SPREAD_HEADER_HEIGHT - VIEW_PADDING * 2) / (trim.height + bleed.top + bleed.bottom),
  );
}

function bubbleLines(text: string, width: number) {
  return wrapLines(text.replace(/\s+/g, " "), Math.max(1, width - 27));
}

function geometryError(spread: Spread) {
  const { trim, bleed, gutter, safeMargin } = spread.page;
  const total = trim.width + trim.height + bleed.left + bleed.top + bleed.right + bleed.bottom;
  if (
    !Number.isFinite(total) ||
    !Number.isFinite(pageScale(spread)) ||
    gutter >= trim.width ||
    safeMargin * 2 >= Math.min(trim.width, trim.height)
  )
    return "Invalid page geometry. Check trim, gutter and margins.";
  return null;
}

function unsupportedChar(value: string): string | null {
  for (const char of value) if (!glyphs.has(char) && !/\s/.test(char)) return char;
  return null;
}

export function cbzLetteringIssue(
  spread: Spread,
  item: { bounds: { x: number; y: number; width: number; height: number }; text: string },
): string | null {
  const invalid = geometryError(spread);
  if (invalid) return invalid;
  if (unsupportedChar(item.text))
    return `The proof font cannot display all lettering on spread ${spread.spreadNumber}.`;
  const scale = pageScale(spread);
  const b = item.bounds;
  const width = Math.floor(b.width * scale);
  if (
    width < 40 ||
    b.x < 0 ||
    b.y < 0 ||
    b.x + b.width > spread.page.trim.width ||
    b.y + b.height > spread.page.trim.height ||
    bubbleLines(item.text, width).length * 14 + 6 > Math.floor(b.height * scale)
  )
    return `Lettering will not fit on spread ${spread.spreadNumber}. Split the text into shorter bubbles.`;
  return null;
}

export function cbzUnsupported(book: Snapshot, options?: { desktop?: boolean }): string | null {
  if (!book.spreads?.length) return "Create a spread in Storyboard first.";
  const char = unsupportedChar(book.project.title);
  if (char) return `The proof font cannot display “${char}” in the book title.`;
  for (const spread of book.spreads) {
    const invalid = geometryError(spread);
    if (invalid) return invalid;
    if (unsupportedChar(spread.title))
      return `The proof font cannot display all characters on spread ${spread.spreadNumber}.`;
    if (options?.desktop && spread.layers.length > 0) {
      const assetsById = new Map(spread.assets.map((asset) => [asset.id, asset]));
      for (const layer of spread.layers) {
        if (!layer.visible || !layer.assetId || layer.opacity <= 0) continue;
        const asset = assetsById.get(layer.assetId);
        if (asset && asset.mediaType === "image/webp")
          return `Desktop comic proof export supports PNG and JPEG artwork. Convert WebP artwork on spread ${spread.spreadNumber} to PNG or JPEG.`;
      }
    }
    for (const item of spread.lettering) {
      const issue = cbzLetteringIssue(spread, item);
      if (issue) return issue;
    }
  }
  return null;
}

function renderSpreadPage(
  spread: Spread,
  ordinal: number,
  artworks?: ReadonlyMap<string, RasterRgba>,
): PageCanvas {
  const size = spreadPageSize(spread.page.pages);
  const canvas = new PageCanvas(size.width, size.height, PAGE_PAPER);
  const heading = `#${String(ordinal).padStart(2, "0")}   ${spread.title}`;
  const full = wrapLines(heading, size.width - 25);
  canvas.drawText(9, 4, (full[0] ?? "") + (full.length > 1 ? "…" : ""), INK);
  const page = spread.page;
  const bleedWidth = page.trim.width + page.bleed.left + page.bleed.right;
  const bleedHeight = page.trim.height + page.bleed.top + page.bleed.bottom;
  const scale = pageScale(spread);
  const originX = (size.width - bleedWidth * scale) / 2;
  const originY = SPREAD_HEADER_HEIGHT + (size.height - SPREAD_HEADER_HEIGHT - bleedHeight * scale) / 2;
  const px = (x: number) => Math.round(originX + (page.bleed.left + x) * scale);
  const py = (y: number) => Math.round(originY + (page.bleed.top + y) * scale);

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

  // Panels: warm white art areas, then attached raster artwork layers, then crisp ink outlines.
  for (const item of spread.panels) {
    const x = px(item.bounds.x);
    const y = py(item.bounds.y);
    const width = px(item.bounds.x + item.bounds.width) - x;
    const height = py(item.bounds.y + item.bounds.height) - y;
    canvas.fillRect(x, y, width, height, PANEL_FILL);
  }

  if (artworks && artworks.size > 0 && spread.layers.length > 0) {
    const assetsById = new Map(spread.assets.map((asset) => [asset.id, asset]));
    const panelsById = new Map(spread.panels.map((item) => [item.id, item]));
    const visibleLayers = [...spread.layers]
      .filter((layer) => layer.visible && layer.assetId !== null && layer.opacity > 0)
      .sort((a, b) => a.zIndex - b.zIndex || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const layer of visibleLayers) {
      if (!layer.assetId) continue;
      const asset = assetsById.get(layer.assetId);
      if (!asset) continue;
      const raster = artworks.get(asset.source.contentHash);
      if (!raster) continue;
      const targetBounds =
        layer.panelId !== null
          ? panelsById.get(layer.panelId)?.bounds
          : { x: 0, y: 0, width: page.trim.width, height: page.trim.height };
      if (!targetBounds) continue;
      const x = px(targetBounds.x);
      const y = py(targetBounds.y);
      const width = px(targetBounds.x + targetBounds.width) - x;
      const height = py(targetBounds.y + targetBounds.height) - y;
      canvas.drawRaster(x, y, width, height, raster, layer.opacity);
    }
  }

  for (const item of spread.panels) {
    const x = px(item.bounds.x);
    const y = py(item.bounds.y);
    const width = px(item.bounds.x + item.bounds.width) - x;
    const height = py(item.bounds.y + item.bounds.height) - y;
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
    const lines = bubbleLines(item.text, Math.floor(item.bounds.width * scale));
    let top = y + Math.floor((height - lines.length * 14) / 2) - 1;
    for (const line of lines) {
      canvas.drawText(x + 20 + (width - 24 - textWidth(line)) / 2, top, line, INK);
      top += 14;
    }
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
  bytes?: number;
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
      `    <Page Image="${index}" ImageSize="${page.bytes}" ImageWidth="${page.width}" ImageHeight="${page.height}" Type="${type}"${double}/>`,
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

  for (const spread of spreads) {
    const error = geometryError(spread);
    if (error) throw Error(error);
  }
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
      png: encodePng(renderSpreadPage(spread, index + 1, options?.artworks)),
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
    pages.map((page) => ({ ...page.record, bytes: page.png.length })),
    anyRtl,
  );
  const entries: ZipEntry[] = [{ name: "ComicInfo.xml", data: encode(info) }];
  for (const page of pages) entries.push({ name: page.name, data: page.png });
  return buildZip(entries, dosDateTime(book.project.updatedAt));
}
