import { resolve } from "node:path";
import { ensureElectron } from "./runtime";

const binary = await ensureElectron();
const child = Bun.spawn([binary, resolve("dist/desktop")], {
  env: { ...process.env, BOOKBIND_BUN: process.execPath },
  stdout: "inherit",
  stderr: "inherit",
  stdin: "ignore",
});
process.exitCode = await child.exited;
