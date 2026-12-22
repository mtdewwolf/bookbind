import { describe, expect, test } from "bun:test";
import { deflateSync, inflateSync } from "node:zlib";
import {
  decodeBase64Bytes,
  encodeBase64Bytes,
  inspectRaster,
  MAX_ARTWORK_BYTES,
  MAX_ARTWORK_DIMENSION,
} from "./artwork";
import { decodePngRgba } from "./png";
import { crc32Range } from "./publication-files";

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32Range(out, 4, 8 + data.length));
  return out;
}

function makeStructuralPng(width: number, height: number, bitDepth = 8, colorType = 2): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = new Uint8Array(13);
  const view = new DataView(ihdrData.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdrData[8] = bitDepth;
  ihdrData[9] = colorType;
  const ihdr = pngChunk("IHDR", ihdrData);
  const idat = pngChunk("IDAT", new Uint8Array([0x78, 0x01, 0x01, 0x00, 0x00, 0xff, 0xff]));
  const iend = pngChunk("IEND", new Uint8Array(0));
  const out = new Uint8Array(sig.length + ihdr.length + idat.length + iend.length);
  let pos = 0;
  for (const part of [sig, ihdr, idat, iend]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

function makeRealRgbaPng(width: number, height: number, pixels: Uint8Array): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = new Uint8Array(13);
  const view = new DataView(ihdrData.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdrData[8] = 8;
  ihdrData[9] = 6; // RGBA
  const raw = new Uint8Array(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter None
    raw.set(pixels.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  const ihdr = pngChunk("IHDR", ihdrData);
  const idat = pngChunk("IDAT", new Uint8Array(deflateSync(raw)));
  const iend = pngChunk("IEND", new Uint8Array(0));
  const out = new Uint8Array(sig.length + ihdr.length + idat.length + iend.length);
  let pos = 0;
  for (const part of [sig, ihdr, idat, iend]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

function makeJpeg(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8, // SOI
    0xff,
    0xe0, // APP0
    0x00,
    0x04,
    0x00,
    0x00,
    0xff,
    0xc0, // SOF0
    0x00,
    0x0b, // length = 11
    0x08, // 8-bit precision
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x03, // RGB/YCbCr
    0x01,
    0x11,
    0x00,
    0xff,
    0xda, // SOS
    0x00,
    0x06,
    0x01,
    0x01,
    0x00,
    0x00,
    0x00, // scan byte
    0xff,
    0xd9, // EOI
  ]);
}

function makeWebpVp8x(width: number, height: number): Uint8Array {
  const out = new Uint8Array(30);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  const view = new DataView(out.buffer);
  view.setUint32(4, 22, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  out.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
  view.setUint32(16, 10, true);
  const w = width - 1;
  const h = height - 1;
  out[24] = w & 0xff;
  out[25] = (w >> 8) & 0xff;
  out[26] = (w >> 16) & 0xff;
  out[27] = h & 0xff;
  out[28] = (h >> 8) & 0xff;
  out[29] = (h >> 16) & 0xff;
  return out;
}

function makeWebpVp8l(width: number, height: number): Uint8Array {
  // 26-byte lossless WebP (tests acceptance of valid small VP8L payloads < 30 bytes).
  const out = new Uint8Array(26);
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  const view = new DataView(out.buffer);
  view.setUint32(4, 18, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8);
  out.set([0x56, 0x50, 0x38, 0x4c], 12); // VP8L
  view.setUint32(16, 6, true);
  out[20] = 0x2f;
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  view.setUint32(21, bits >>> 0, true);
  return out;
}

describe("inspectRaster", () => {
  test("sniffs structurally valid PNG, JPEG, and WebP (including 26-byte VP8L)", () => {
    expect(inspectRaster(makeStructuralPng(640, 480))).toEqual({
      mediaType: "image/png",
      widthPx: 640,
      heightPx: 480,
    });
    expect(inspectRaster(makeJpeg(1200, 900))).toEqual({
      mediaType: "image/jpeg",
      widthPx: 1200,
      heightPx: 900,
    });
    expect(inspectRaster(makeWebpVp8x(800, 600))).toEqual({
      mediaType: "image/webp",
      widthPx: 800,
      heightPx: 600,
    });
    expect(inspectRaster(makeWebpVp8l(320, 240))).toEqual({
      mediaType: "image/webp",
      widthPx: 320,
      heightPx: 240,
    });
  });

  test("rejects SVG, truncated headers, trailing polyglot bytes, and decompression bombs", () => {
    expect(inspectRaster(new TextEncoder().encode("<svg><script>alert(1)</script></svg>"))).toBeNull();
    expect(inspectRaster(new Uint8Array(0))).toBeNull();
    expect(inspectRaster(makeStructuralPng(640, 480).subarray(0, 33))).toBeNull(); // header-only stub
    expect(inspectRaster(makeStructuralPng(0, 100))).toBeNull();
    expect(inspectRaster(makeStructuralPng(MAX_ARTWORK_DIMENSION + 1, 100))).toBeNull();
    expect(inspectRaster(makeStructuralPng(8000, 8000))).toBeNull(); // 64M > 40M pixel bomb cap
    expect(inspectRaster(new Uint8Array(MAX_ARTWORK_BYTES + 1))).toBeNull();

    // Trailing HTML/SVG polyglot bytes after valid PNG, JPEG, and WebP containers are rejected.
    const trailer = new TextEncoder().encode("<script>alert(1)</script>");
    for (const valid of [makeStructuralPng(32, 32), makeJpeg(32, 32), makeWebpVp8l(32, 32)]) {
      const polyglot = new Uint8Array(valid.length + trailer.length);
      polyglot.set(valid, 0);
      polyglot.set(trailer, valid.length);
      expect(inspectRaster(polyglot)).toBeNull();
    }
  });
});

describe("decodePngRgba", () => {
  test("decodes real zlib RGBA PNG preserving straight alpha and downscales cleanly", () => {
    const pixels = new Uint8Array([
      255,
      0,
      0,
      255, // opaque red
      0,
      255,
      0,
      128, // half-transparent green
      0,
      0,
      255,
      0, // fully transparent blue
      20,
      40,
      60,
      200,
    ]);
    const png = makeRealRgbaPng(2, 2, pixels);
    const inflate = (data: Uint8Array, maxOutputLength: number) =>
      new Uint8Array(inflateSync(data, { maxOutputLength }));
    const decoded = decodePngRgba(png, inflate);
    expect(decoded).not.toBeNull();
    expect(decoded?.width).toBe(2);
    expect(decoded?.height).toBe(2);
    expect(Array.from(decoded?.rgba ?? [])).toEqual(Array.from(pixels));

    const scaled = decodePngRgba(png, inflate, 1);
    expect(scaled?.width).toBe(1);
    expect(scaled?.height).toBe(1);

    // A 1x1 PNG whose IDAT expands to 64 KiB (zlib bomb) is rejected via maxOutputLength.
    const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdrData = new Uint8Array(13);
    const view = new DataView(ihdrData.buffer);
    view.setUint32(0, 1);
    view.setUint32(4, 1);
    ihdrData[8] = 8;
    ihdrData[9] = 6;
    const bombIdat = pngChunk("IDAT", new Uint8Array(deflateSync(new Uint8Array(65536))));
    const bombPng = Buffer.concat([
      sig,
      pngChunk("IHDR", ihdrData),
      bombIdat,
      pngChunk("IEND", new Uint8Array(0)),
    ]);
    let observedMax = 0;
    const bombDecoded = decodePngRgba(new Uint8Array(bombPng), (data, maxOutputLength) => {
      observedMax = maxOutputLength;
      return new Uint8Array(inflateSync(data, { maxOutputLength }));
    });
    expect(observedMax).toBe(5); // 1 * (4 + 1)
    expect(bombDecoded).toBeNull();
  });
});

describe("base64 helpers", () => {
  test("round-trips binary bytes and reports accurate byte limits", () => {
    const sample = makeStructuralPng(128, 64);
    const encoded = encodeBase64Bytes(sample);
    expect(decodeBase64Bytes(encoded)).toEqual(sample);
    expect(() => decodeBase64Bytes("")).toThrow();
    expect(() => decodeBase64Bytes("not valid base64!!")).toThrow();
    expect(() => decodeBase64Bytes(encoded, 10)).toThrow(/10 bytes limit/);
  });
});
