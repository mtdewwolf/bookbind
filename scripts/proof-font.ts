// Rebuild the Latin proof lettering from the same licensed face used in the UI.
// Committing its coverage masks keeps exported PNGs identical on every OS.
import { chromium } from "playwright";

const face = await Bun.file(
  "apps/web/node_modules/@fontsource-variable/source-sans-3/files/source-sans-3-latin-wght-normal.woff2",
).bytes();
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  const masks = await page.evaluate(async (bytes) => {
    const data = Uint8Array.from(atob(bytes), (char) => char.charCodeAt(0));
    const font = new FontFace("Proof", data, { weight: "100 900" });
    await font.load();
    document.fonts.add(font);
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 16;
    const paint = canvas.getContext("2d", { willReadFrequently: true });
    if (!paint) throw Error("Missing drawing context");
    paint.font = "550 12px Proof";
    const latin = (start: number, length: number) =>
      Array.from({ length }, (_, i) => String.fromCharCode(start + i)).join("");
    const alphabet = `${latin(32, 95) + latin(160, 96)}ŒœŠšŸŽžƒˆ˜–—‘’‚“”„†‡•…‰‹›€™`;
    const output: Record<string, string> = {};
    for (const char of alphabet) {
      const width = Math.max(1, Math.ceil(paint.measureText(char).width));
      paint.clearRect(0, 0, 32, 16);
      paint.fillText(char, 0, 12);
      const pixels = paint.getImageData(0, 0, width, 16).data;
      // Each byte holds two 4-bit coverage values. A glyph has sixteen scan lines.
      const packed = [];
      for (let pixel = 0; pixel < pixels.length; pixel += 8)
        packed.push(((pixels[pixel + 3] ?? 0) & 240) | ((pixels[pixel + 7] ?? 0) >>> 4));
      output[char] = btoa(String.fromCharCode(...packed));
    }
    return output;
  }, Buffer.from(face).toString("base64"));
  await Bun.write("packages/core/src/proof-font.json", `${JSON.stringify(masks, null, 2)}\n`);
} finally {
  await browser.close();
}
