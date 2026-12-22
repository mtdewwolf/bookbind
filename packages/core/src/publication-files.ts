export function isoDateTime(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}Z`
  );
}

export function dosDateTime(ms: number): { time: number; date: number } {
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

export function crc32Range(data: Uint8Array, start: number, end: number): number {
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

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

export function buildZip(entries: ZipEntry[], dos: { time: number; date: number }): Uint8Array {
  if (entries.length > 0xffff) throw Error("Too many entries for ZIP32.");
  const prepared = entries.map((entry) => {
    const name = encode(entry.name);
    if (name.length > 0xffff) throw Error("ZIP entry name too long.");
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
  if (total > 0xffffffff) throw new Error("Publication exceeds the 4 GiB ZIP32 limit.");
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

const encoder = new TextEncoder();
export const encode = (value: string) => encoder.encode(value);

export function escapeXml(value: string) {
  let clean = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (
      code === 9 ||
      code === 10 ||
      (code >= 32 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd) ||
      code >= 0x10000
    )
      clean += char;
  }
  return clean
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
