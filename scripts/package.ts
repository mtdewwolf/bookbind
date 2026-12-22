import { chmod, copyFile, cp, mkdir, rename, rm } from "node:fs/promises";
import { createPackage } from "@electron/asar";
import { ensureElectron } from "./runtime";

if (process.platform !== "linux")
  throw new Error("The verified package target is Linux. Use bun run dev on other platforms.");
await ensureElectron();
const dest = `release/Bookbind-linux-${process.arch}`;
await rm(dest, { recursive: true, force: true });
await mkdir(dest, { recursive: true });
await cp("node_modules/electron/dist", dest, { recursive: true, dereference: true });
await rename(`${dest}/electron`, `${dest}/bookbind`);
await rm(`${dest}/resources/default_app.asar`, { force: true });
await createPackage("dist/desktop", `${dest}/resources/app.asar`);
await cp("dist/sidecar", `${dest}/resources/sidecar`, { recursive: true });
await copyFile(process.execPath, `${dest}/resources/sidecar/bun`);
await chmod(`${dest}/resources/sidecar/bun`, 0o755);
await copyFile("LICENSE", `${dest}/LICENSE`);
await cp("third-party", `${dest}/third-party`, { recursive: true });
console.log(`Packaged ${dest}/bookbind`);
