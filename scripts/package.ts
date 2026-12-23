import { createHash } from "node:crypto";
import { chmod, copyFile, cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createPackage } from "@electron/asar";
import { buildApp } from "./build";
import { assertBuildManifestMatches, resolveBuildOptions } from "./channel";
import { isPackagePlatform, packageLayout, patchMacInfoPlist } from "./package-layout";
import { ensureElectron } from "./runtime";

async function runChecked(
  cmd: string[],
  options?: { cwd?: string; env?: Record<string, string | undefined> },
) {
  const proc = Bun.spawn(cmd, {
    cwd: options?.cwd,
    env: options?.env ? { ...process.env, ...options.env } : process.env,
    stdout: "inherit",
    stderr: "inherit",
  });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`Command failed (${code}): ${cmd.join(" ")}`);
}

if (!isPackagePlatform(process.platform))
  throw new Error(`Unsupported packaging platform: ${process.platform}.`);

const wantArchive = process.argv.includes("--archive");
const skipBuild = process.argv.includes("--skip-build");
const { channel, version } = resolveBuildOptions();

if (!skipBuild) {
  await buildApp({ channel, version });
} else {
  const manifest = JSON.parse(await readFile("dist/desktop/package.json", "utf8")) as {
    channel?: unknown;
    version?: unknown;
  };
  assertBuildManifestMatches(manifest, { channel, version });
}

await ensureElectron();
const layout = packageLayout(process.platform, process.arch, version, channel);

await rm(layout.releaseDir, { recursive: true, force: true });
await mkdir(layout.releaseDir, { recursive: true });
await cp(layout.electronSource, layout.bundleRoot, {
  recursive: true,
  dereference: process.platform !== "darwin",
});
await rename(layout.sourceExe, layout.targetExe);

if (process.platform === "darwin") {
  const plistPath = join(layout.bundleRoot, "Contents", "Info.plist");
  const patched = patchMacInfoPlist(await readFile(plistPath, "utf8"), version, channel);
  await writeFile(plistPath, patched, "utf8");
}

await rm(join(layout.resourcesDir, "default_app.asar"), { force: true });
await createPackage("dist/desktop", join(layout.resourcesDir, "app.asar"));
const sidecarDir = join(layout.resourcesDir, "sidecar");
await cp("dist/sidecar", sidecarDir, { recursive: true });
const bunTarget = join(sidecarDir, layout.bunName);
await copyFile(process.execPath, bunTarget);
if (process.platform !== "win32") await chmod(bunTarget, 0o755);

for (const dir of layout.noticesDirs) {
  await copyFile("LICENSE", join(dir, "LICENSE"));
  await cp("third-party", join(dir, "third-party"), { recursive: true });
}

if (process.platform === "darwin") {
  const identity = process.env.BOOKBIND_CODESIGN_IDENTITY?.trim() || "-";
  const args =
    identity === "-"
      ? ["codesign", "--force", "--deep", "--sign", "-", layout.bundleRoot]
      : [
          "codesign",
          "--force",
          "--deep",
          "--options",
          "runtime",
          "--timestamp",
          "--sign",
          identity,
          layout.bundleRoot,
        ];
  await runChecked(args);
}

console.log(`Packaged ${layout.productName} (${channel} v${version}) -> ${layout.executablePath}`);

if (wantArchive) {
  const artifactsDir = resolve("release", "artifacts");
  await mkdir(artifactsDir, { recursive: true });
  const archivePath = join(artifactsDir, layout.archiveName);
  await rm(archivePath, { force: true });
  if (process.platform === "linux") {
    await runChecked([
      "tar",
      "-czf",
      archivePath,
      "-C",
      dirname(layout.releaseDir),
      layout.archiveRootDir,
    ]);
  } else if (process.platform === "darwin") {
    await runChecked([
      "ditto",
      "-c",
      "-k",
      "--sequesterRsrc",
      "--keepParent",
      layout.bundleRoot,
      archivePath,
    ]);
  } else {
    await runChecked(
      [
        "powershell",
        "-NoProfile",
        "-Command",
        "Compress-Archive -LiteralPath $env:BOOKBIND_ARCHIVE_SRC -DestinationPath $env:BOOKBIND_ARCHIVE_DEST -Force",
      ],
      {
        env: {
          BOOKBIND_ARCHIVE_SRC: resolve(layout.releaseDir),
          BOOKBIND_ARCHIVE_DEST: archivePath,
        },
      },
    );
  }
  const bytes = await readFile(archivePath);
  const digest = createHash("sha256").update(bytes).digest("hex");
  await writeFile(`${archivePath}.sha256`, `${digest}  ${layout.archiveName}\n`, "utf8");
  console.log(`Archived ${archivePath} (${digest.slice(0, 12)}…)`);
}
