import { readFileSync } from "node:fs";
import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const rootPkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
  version: string;
};
const rawChannel = (process.env.BOOKBIND_CHANNEL ?? "stable").trim().toLowerCase() || "stable";
if (rawChannel !== "stable" && rawChannel !== "nightly" && rawChannel !== "dev") {
  throw new Error(`Unknown BOOKBIND_CHANNEL: ${rawChannel}`);
}
const productName =
  process.env.BOOKBIND_PRODUCT_NAME?.trim() ||
  (rawChannel === "nightly" ? "Bookbind Nightly" : rawChannel === "dev" ? "Bookbind Dev" : "Bookbind");
const version = process.env.BOOKBIND_VERSION?.trim() || rootPkg.version;
if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/.test(version)) {
  throw new Error(`Invalid BOOKBIND_VERSION: ${version}`);
}

export default defineConfig({
  base: "./",
  plugins: [
    react(),
    tailwind(),
    {
      name: "bookbind-channel-title",
      transformIndexHtml(html) {
        return html.replace(/<title>[^<]*<\/title>/, `<title>${productName}</title>`);
      },
    },
  ],
  define: {
    __BOOKBIND_CHANNEL__: JSON.stringify(rawChannel),
    __BOOKBIND_VERSION__: JSON.stringify(version),
  },
  build: { target: "es2023", assetsInlineLimit: 0, chunkSizeWarningLimit: 1200 },
});
