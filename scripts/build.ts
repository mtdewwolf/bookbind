import { cp, mkdir, rm } from "node:fs/promises";
import { version } from "../package.json";

await rm("dist", { recursive: true, force: true });
await mkdir("dist/desktop", { recursive: true });
await cp("apps/web/dist", "dist/desktop/web", { recursive: true });
await Bun.write(
  "dist/desktop/package.json",
  JSON.stringify({ name: "bookbind", productName: "Bookbind", version, main: "main.cjs" }),
);
for (const entry of ["main", "preload", "server"]) {
  const server = entry === "server";
  const result = await Bun.build({
    entrypoints: [server ? "apps/server/src/main.ts" : `apps/desktop/src/${entry}.ts`],
    outdir: server ? "dist/sidecar" : "dist/desktop",
    target: server ? "bun" : "node",
    external: server ? [] : ["electron", "bufferutil", "utf-8-validate"],
    naming: server ? "server.js" : "[name].cjs",
    format: server ? "esm" : "cjs",
  });
  if (!result.success) throw new AggregateError(result.logs, "Bundle failed");
}
