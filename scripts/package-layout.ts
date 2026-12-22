import { join } from "node:path";

export type PackagePlatform = "linux" | "darwin" | "win32";

export interface PackageLayout {
  platform: PackagePlatform;
  arch: string;
  version: string;
  releaseDir: string;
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

export function packageLayout(platform: PackagePlatform, arch: string, version: string): PackageLayout {
  if (!/^[a-z0-9._-]+$/i.test(arch)) throw new Error(`Unsupported architecture: ${arch}`);
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/.test(version))
    throw new Error(`Invalid package version: ${version}`);

  const releaseDir = join("release", `Bookbind-${platform}-${arch}`);
  if (platform === "darwin") {
    const bundleRoot = join(releaseDir, "Bookbind.app");
    const resourcesDir = join(bundleRoot, "Contents", "Resources");
    return {
      platform,
      arch,
      version,
      releaseDir,
      bundleRoot,
      electronSource: join("node_modules", "electron", "dist", "Electron.app"),
      sourceExe: join(bundleRoot, "Contents", "MacOS", "Electron"),
      targetExe: join(bundleRoot, "Contents", "MacOS", "Bookbind"),
      executablePath: join(bundleRoot, "Contents", "MacOS", "Bookbind"),
      resourcesDir,
      noticesDirs: [releaseDir, resourcesDir],
      bunName: "bun",
      archiveName: `Bookbind-${version}-darwin-${arch}.zip`,
      archiveKind: "zip",
    };
  }
  if (platform === "win32") {
    const resourcesDir = join(releaseDir, "resources");
    return {
      platform,
      arch,
      version,
      releaseDir,
      bundleRoot: releaseDir,
      electronSource: join("node_modules", "electron", "dist"),
      sourceExe: join(releaseDir, "electron.exe"),
      targetExe: join(releaseDir, "Bookbind.exe"),
      executablePath: join(releaseDir, "Bookbind.exe"),
      resourcesDir,
      noticesDirs: [releaseDir],
      bunName: "bun.exe",
      archiveName: `Bookbind-${version}-win32-${arch}.zip`,
      archiveKind: "zip",
    };
  }
  const resourcesDir = join(releaseDir, "resources");
  return {
    platform,
    arch,
    version,
    releaseDir,
    bundleRoot: releaseDir,
    electronSource: join("node_modules", "electron", "dist"),
    sourceExe: join(releaseDir, "electron"),
    targetExe: join(releaseDir, "bookbind"),
    executablePath: join(releaseDir, "bookbind"),
    resourcesDir,
    noticesDirs: [releaseDir],
    bunName: "bun",
    archiveName: `Bookbind-${version}-linux-${arch}.tar.gz`,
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

export function patchMacInfoPlist(xml: string, version: string): string {
  let next = xml;
  next = setPlistString(next, "CFBundleName", "Bookbind");
  next = setPlistString(next, "CFBundleDisplayName", "Bookbind");
  next = setPlistString(next, "CFBundleExecutable", "Bookbind");
  next = setPlistString(next, "CFBundleIdentifier", "com.bookbind.studio");
  next = setPlistString(next, "CFBundleShortVersionString", version);
  next = setPlistString(next, "CFBundleVersion", version);
  return next;
}
