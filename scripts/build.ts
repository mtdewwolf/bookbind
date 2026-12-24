import { cp, mkdir, rm } from "node:fs/promises";
import { getChannelSpec } from "../packages/core/src/channel";
import { type BuildOptions, resolveBuildOptions } from "./channel";

async function runChecked(cmd: string[], env: Record<string, string | undefined>) {
  const proc = Bun.spawn(cmd, {
    env: { ...process.env, ...env },
    stdout: "inherit",
    stderr: "inherit",
  });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`Command failed (${code}): ${cmd.join(" ")}`);
}

export async function buildApp(options: BuildOptions): Promise<void> {
  const { channel, version } = options;
  const spec = getChannelSpec(channel);

  await runChecked([process.execPath, "run", "--filter", "@bookbind/web", "build"], {
    BOOKBIND_CHANNEL: channel,
    BOOKBIND_VERSION: version,
    BOOKBIND_PRODUCT_NAME: spec.productName,
  });

  await rm("dist", { recursive: true, force: true });
  await mkdir("dist/desktop", { recursive: true });
  await cp("apps/web/dist", "dist/desktop/web", { recursive: true });
  await Bun.write(
    "dist/desktop/package.json",
    JSON.stringify({
      name: spec.packageName,
      productName: spec.productName,
      version,
      channel,
      main: "main.cjs",
    }),
  );

  const define = {
    __BOOKBIND_CHANNEL__: JSON.stringify(channel),
    __BOOKBIND_VERSION__: JSON.stringify(version),
  };

  for (const entry of ["main", "preload", "server"]) {
    const server = entry === "server";
    const result = await Bun.build({
      entrypoints: [server ? "apps/server/src/main.ts" : `apps/desktop/src/${entry}.ts`],
      outdir: server ? "dist/sidecar" : "dist/desktop",
      target: server ? "bun" : "node",
      external: server ? [] : ["electron", "bufferutil", "utf-8-validate"],
      naming: server ? "server.js" : "[name].cjs",
      format: server ? "esm" : "cjs",
      define,
    });
    if (!result.success) throw new AggregateError(result.logs, "Bundle failed");
  }
}

if (import.meta.main) {
  const options = resolveBuildOptions();
  await buildApp(options);
}
