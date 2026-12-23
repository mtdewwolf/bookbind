import { join } from "node:path";
import { getChannelSpec, isValidSemver, type ReleaseChannel } from "../packages/core/src/channel";

export type PackagePlatform = "linux" | "darwin" | "win32";

export interface PackageLayout {
  channel: ReleaseChannel;
  productName: string;
  packageSlug: string;
  platform: PackagePlatform;
  arch: string;
  version: string;
  releaseDir: string;
  archiveRootDir: string;
  bundleRoot: string;
  electronSource: string;
  sourceExe: string;
  targetExe: string;
  executablePath: string;
  resourcesDir: string;
  noticesDirs: string[];
  bunName: string;
  archiveName: string;
  archiveKind: "tar.gz" | "zip";
}

export function isPackagePlatform(value: string): value is PackagePlatform {
  return value === "linux" || value === "darwin" || value === "win32";
}

export function packageLayout(
  platform: PackagePlatform,
  arch: string,
  version: string,
  channel: ReleaseChannel = "stable",
): PackageLayout {
  if (!/^[a-z0-9._-]+$/i.test(arch)) throw new Error(`Unsupported architecture: ${arch}`);
  if (!isValidSemver(version)) throw new Error(`Invalid package version: ${version}`);

  const spec = getChannelSpec(channel);
  const archiveRootDir = `${spec.packageSlug}-${platform}-${arch}`;
  const releaseDir = join("release", archiveRootDir);

  if (platform === "darwin") {
    const bundleRoot = join(releaseDir, spec.macAppName);
    const resourcesDir = join(bundleRoot, "Contents", "Resources");
    return {
      channel,
      productName: spec.productName,
      packageSlug: spec.packageSlug,
      platform,
      arch,
      version,
      releaseDir,
      archiveRootDir: spec.macAppName,
      bundleRoot,
      electronSource: join("node_modules", "electron", "dist", "Electron.app"),
      sourceExe: join(bundleRoot, "Contents", "MacOS", "Electron"),
      targetExe: join(bundleRoot, "Contents", "MacOS", spec.productName),
      executablePath: join(bundleRoot, "Contents", "MacOS", spec.productName),
      resourcesDir,
      noticesDirs: [releaseDir, resourcesDir],
      bunName: "bun",
      archiveName: `${spec.packageSlug}-${version}-darwin-${arch}.zip`,
      archiveKind: "zip",
    };
  }
  if (platform === "win32") {
    const resourcesDir = join(releaseDir, "resources");
    return {
      channel,
      productName: spec.productName,
      packageSlug: spec.packageSlug,
      platform,
      arch,
      version,
      releaseDir,
      archiveRootDir,
      bundleRoot: releaseDir,
      electronSource: join("node_modules", "electron", "dist"),
      sourceExe: join(releaseDir, "electron.exe"),
      targetExe: join(releaseDir, spec.winExecutable),
      executablePath: join(releaseDir, spec.winExecutable),
      resourcesDir,
      noticesDirs: [releaseDir],
      bunName: "bun.exe",
      archiveName: `${spec.packageSlug}-${version}-win32-${arch}.zip`,
      archiveKind: "zip",
    };
  }
  const resourcesDir = join(releaseDir, "resources");
  return {
    channel,
    productName: spec.productName,
    packageSlug: spec.packageSlug,
    platform,
    arch,
    version,
    releaseDir,
    archiveRootDir,
    bundleRoot: releaseDir,
    electronSource: join("node_modules", "electron", "dist"),
    sourceExe: join(releaseDir, "electron"),
    targetExe: join(releaseDir, spec.linuxExecutable),
    executablePath: join(releaseDir, spec.linuxExecutable),
    resourcesDir,
    noticesDirs: [releaseDir],
    bunName: "bun",
    archiveName: `${spec.packageSlug}-${version}-linux-${arch}.tar.gz`,
    archiveKind: "tar.gz",
  };
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function setPlistString(xml: string, key: string, value: string): string {
  const safe = escapeXml(value);
  const pattern = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`);
  if (pattern.test(xml)) return xml.replace(pattern, `$1${safe}$2`);
  const insert = `\t<key>${key}</key>\n\t<string>${safe}</string>\n</dict>`;
  if (!xml.includes("</dict>")) throw new Error("Invalid Info.plist: missing </dict>.");
  return xml.replace("</dict>", insert);
}

export function patchMacInfoPlist(
  xml: string,
  version: string,
  channel: ReleaseChannel = "stable",
): string {
  const spec = getChannelSpec(channel);
  let next = xml;
  next = setPlistString(next, "CFBundleName", spec.productName);
  next = setPlistString(next, "CFBundleDisplayName", spec.productName);
  next = setPlistString(next, "CFBundleExecutable", spec.productName);
  next = setPlistString(next, "CFBundleIdentifier", spec.appId);
  next = setPlistString(next, "CFBundleShortVersionString", version);
  next = setPlistString(next, "CFBundleVersion", version);
  return next;
}
