import { existsSync } from "node:fs";
import { resolve } from "node:path";
export async function ensureElectron() {
  const filename =
    process.platform === "darwin"
      ? "Electron.app/Contents/MacOS/Electron"
      : process.platform === "win32"
        ? "electron.exe"
        : "electron";
  const path = resolve("node_modules/electron/dist", filename);
  if (!existsSync(path)) {
    const proc = Bun.spawn([process.execPath, "node_modules/electron/install.js"], {
      stderr: "inherit",
      stdout: "inherit",
    });
    if ((await proc.exited) !== 0 || !existsSync(path))
      throw new Error("Electron runtime download failed.");
  }
  return path;
}
