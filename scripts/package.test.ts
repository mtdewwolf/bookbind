import { expect, test } from "bun:test";
import { join } from "node:path";
import { packageLayout, patchMacInfoPlist } from "./package-layout";

test("packageLayout produces deterministic cross-platform paths and archive names", () => {
  const linux = packageLayout("linux", "x64", "0.1.0-alpha.1");
  expect(linux.executablePath).toBe(join("release", "Bookbind-linux-x64", "bookbind"));
  expect(linux.resourcesDir).toBe(join("release", "Bookbind-linux-x64", "resources"));
  expect(linux.bunName).toBe("bun");
  expect(linux.archiveName).toBe("Bookbind-0.1.0-alpha.1-linux-x64.tar.gz");
  expect(linux.archiveKind).toBe("tar.gz");

  const mac = packageLayout("darwin", "arm64", "0.1.0-alpha.1");
  expect(mac.bundleRoot).toBe(join("release", "Bookbind-darwin-arm64", "Bookbind.app"));
  expect(mac.executablePath).toBe(
    join("release", "Bookbind-darwin-arm64", "Bookbind.app", "Contents", "MacOS", "Bookbind"),
  );
  expect(mac.resourcesDir).toBe(
    join("release", "Bookbind-darwin-arm64", "Bookbind.app", "Contents", "Resources"),
  );
  expect(mac.noticesDirs).toEqual([
    join("release", "Bookbind-darwin-arm64"),
    join("release", "Bookbind-darwin-arm64", "Bookbind.app", "Contents", "Resources"),
  ]);
  expect(mac.archiveName).toBe("Bookbind-0.1.0-alpha.1-darwin-arm64.zip");

  const win = packageLayout("win32", "x64", "0.1.0-alpha.1");
  expect(win.executablePath).toBe(join("release", "Bookbind-win32-x64", "Bookbind.exe"));
  expect(win.bunName).toBe("bun.exe");
  expect(win.archiveName).toBe("Bookbind-0.1.0-alpha.1-win32-x64.zip");

  expect(() => packageLayout("linux", "../bad", "0.1.0")).toThrow(/architecture/i);
  expect(() => packageLayout("linux", "x64", "not-a-semver")).toThrow(/version/i);
});

test("patchMacInfoPlist updates existing bundle metadata and inserts missing keys safely", () => {
  const sample = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
\t<key>CFBundleName</key>
\t<string>Electron</string>
\t<key>CFBundleExecutable</key>
\t<string>Electron</string>
\t<key>CFBundleIdentifier</key>
\t<string>com.github.Electron</string>
</dict>
</plist>`;
  const patched = patchMacInfoPlist(sample, "0.1.0-alpha.1");
  expect(patched).toContain("<key>CFBundleName</key>\n\t<string>Bookbind</string>");
  expect(patched).toContain("<key>CFBundleDisplayName</key>\n\t<string>Bookbind</string>");
  expect(patched).toContain("<key>CFBundleExecutable</key>\n\t<string>Bookbind</string>");
  expect(patched).toContain("<key>CFBundleIdentifier</key>\n\t<string>com.bookbind.studio</string>");
  expect(patched).toContain("<key>CFBundleShortVersionString</key>\n\t<string>0.1.0-alpha.1</string>");
  expect(patched).toContain("<key>CFBundleVersion</key>\n\t<string>0.1.0-alpha.1</string>");
  expect(patched).not.toContain("com.github.Electron");
  expect(() => patchMacInfoPlist("<plist></plist>", "0.1.0")).toThrow(/Info\.plist/i);
});
