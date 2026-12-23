import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  assertBuildManifestMatches,
  resolveBuildOptions,
  resolveCiContext,
  resolveReleaseContext,
} from "./channel";
import { packageLayout, patchMacInfoPlist } from "./package-layout";

test("packageLayout produces deterministic cross-platform paths and archive names per channel", () => {
  const linux = packageLayout("linux", "x64", "0.1.0-alpha.1");
  expect(linux.executablePath).toBe(join("release", "Bookbind-linux-x64", "bookbind"));
  expect(linux.resourcesDir).toBe(join("release", "Bookbind-linux-x64", "resources"));
  expect(linux.archiveRootDir).toBe("Bookbind-linux-x64");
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

  const nightlyLinux = packageLayout("linux", "x64", "0.1.0-nightly.20261223.a55ec90", "nightly");
  expect(nightlyLinux.releaseDir).toBe(join("release", "Bookbind-Nightly-linux-x64"));
  expect(nightlyLinux.executablePath).toBe(
    join("release", "Bookbind-Nightly-linux-x64", "bookbind-nightly"),
  );
  expect(nightlyLinux.archiveName).toBe(
    "Bookbind-Nightly-0.1.0-nightly.20261223.a55ec90-linux-x64.tar.gz",
  );

  const nightlyMac = packageLayout("darwin", "arm64", "0.1.0-beta.1", "nightly");
  expect(nightlyMac.bundleRoot).toBe(
    join("release", "Bookbind-Nightly-darwin-arm64", "Bookbind Nightly.app"),
  );
  expect(nightlyMac.executablePath).toBe(
    join(
      "release",
      "Bookbind-Nightly-darwin-arm64",
      "Bookbind Nightly.app",
      "Contents",
      "MacOS",
      "Bookbind Nightly",
    ),
  );
  expect(nightlyMac.archiveName).toBe("Bookbind-Nightly-0.1.0-beta.1-darwin-arm64.zip");

  const devWin = packageLayout("win32", "x64", "0.1.0-dev.20261223.a55ec90", "dev");
  expect(devWin.releaseDir).toBe(join("release", "Bookbind-Dev-win32-x64"));
  expect(devWin.executablePath).toBe(join("release", "Bookbind-Dev-win32-x64", "Bookbind-Dev.exe"));
  expect(devWin.archiveName).toBe("Bookbind-Dev-0.1.0-dev.20261223.a55ec90-win32-x64.zip");

  expect(() => packageLayout("linux", "../bad", "0.1.0")).toThrow(/architecture/i);
  expect(() => packageLayout("linux", "x64", "not-a-semver")).toThrow(/version/i);
});

test("patchMacInfoPlist updates channel-isolated bundle metadata and inserts missing keys safely", () => {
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
  const patched = patchMacInfoPlist(sample, "0.1.0-alpha.1", "stable");
  expect(patched).toContain("<key>CFBundleName</key>\n\t<string>Bookbind</string>");
  expect(patched).toContain("<key>CFBundleDisplayName</key>\n\t<string>Bookbind</string>");
  expect(patched).toContain("<key>CFBundleExecutable</key>\n\t<string>Bookbind</string>");
  expect(patched).toContain("<key>CFBundleIdentifier</key>\n\t<string>com.bookbind.studio</string>");
  expect(patched).toContain("<key>CFBundleShortVersionString</key>\n\t<string>0.1.0-alpha.1</string>");
  expect(patched).toContain("<key>CFBundleVersion</key>\n\t<string>0.1.0-alpha.1</string>");
  expect(patched).not.toContain("com.github.Electron");

  const nightly = patchMacInfoPlist(sample, "0.1.0-beta.1", "nightly");
  expect(nightly).toContain("<key>CFBundleDisplayName</key>\n\t<string>Bookbind Nightly</string>");
  expect(nightly).toContain("<key>CFBundleExecutable</key>\n\t<string>Bookbind Nightly</string>");
  expect(nightly).toContain(
    "<key>CFBundleIdentifier</key>\n\t<string>com.bookbind.studio.nightly</string>",
  );

  const dev = patchMacInfoPlist(sample, "0.1.0-dev.20261223.a55ec90", "dev");
  expect(dev).toContain("<key>CFBundleDisplayName</key>\n\t<string>Bookbind Dev</string>");
  expect(dev).toContain("<key>CFBundleIdentifier</key>\n\t<string>com.bookbind.studio.dev</string>");

  expect(() => patchMacInfoPlist("<plist></plist>", "0.1.0")).toThrow(/Info\.plist/i);
});

test("resolveBuildOptions, resolveCiContext, and resolveReleaseContext keep channel metadata consistent", () => {
  expect(resolveBuildOptions([], {}, "0.1.0")).toEqual({ channel: "stable", version: "0.1.0" });
  expect(resolveBuildOptions(["--channel", "nightly"], {}, "0.1.0")).toEqual({
    channel: "nightly",
    version: "0.1.0",
  });
  expect(
    resolveBuildOptions(
      ["--channel=dev", "--version=0.2.0-dev.1"],
      { BOOKBIND_CHANNEL: "nightly" },
      "0.1.0",
    ),
  ).toEqual({ channel: "dev", version: "0.2.0-dev.1" });
  expect(() => resolveBuildOptions(["--channel", "canary"], {}, "0.1.0")).toThrow(
    /Unknown release channel/,
  );
  expect(() => resolveBuildOptions(["--version", "bad"], {}, "0.1.0")).toThrow(/Invalid build version/);

  expect(resolveCiContext({ GITHUB_REF_NAME: "dev" }, "0.1.0")).toMatchObject({
    channel: "dev",
    packageSlug: "Bookbind-Dev",
    linuxDir: "Bookbind-Dev-linux-x64",
    linuxExe: "bookbind-dev",
  });
  expect(
    resolveCiContext({ GITHUB_BASE_REF: "nightly", GITHUB_REF_NAME: "feat/foo" }, "0.1.0"),
  ).toMatchObject({
    channel: "nightly",
    packageSlug: "Bookbind-Nightly",
  });
  expect(resolveCiContext({ GITHUB_REF_NAME: "main" }, "0.1.0")).toMatchObject({
    channel: "stable",
    packageSlug: "Bookbind",
  });

  const stableTag = resolveReleaseContext({
    ref: "refs/tags/v1.0.0",
    refName: "v1.0.0",
    sha: "a55ec9012345",
    dateStamp: "20261223",
    pkgVersion: "1.0.0",
  });
  expect(stableTag).toMatchObject({
    channel: "stable",
    version: "1.0.0",
    releaseTag: "v1.0.0",
    prerelease: false,
    rolling: false,
    shouldPublish: true,
  });

  const betaTag = resolveReleaseContext({
    ref: "refs/tags/v0.2.0-beta.1",
    refName: "v0.2.0-beta.1",
    sha: "a55ec9012345",
    dateStamp: "20261223",
    pkgVersion: "0.2.0-beta.1",
  });
  expect(betaTag).toMatchObject({
    channel: "nightly",
    version: "0.2.0-beta.1",
    packageSlug: "Bookbind-Nightly",
    prerelease: true,
    rolling: false,
    shouldPublish: true,
  });

  const rollingNightly = resolveReleaseContext({
    eventName: "workflow_call",
    ref: "refs/heads/main",
    refName: "main",
    inputChannel: "nightly",
    inputPublish: "true",
    inputRef: "A55EC9012345",
    sha: "A55EC9012345",
    dateStamp: "20261223",
    pkgVersion: "0.1.0-alpha.1",
  });
  expect(rollingNightly).toMatchObject({
    channel: "nightly",
    channelBranch: "nightly",
    version: "0.1.0-nightly.20261223.ga55ec90",
    releaseTag: "nightly-latest",
    prerelease: true,
    rolling: true,
    shouldPublish: true,
  });

  expect(() =>
    resolveReleaseContext({
      eventName: "workflow_dispatch",
      ref: "refs/heads/main",
      refName: "main",
      inputChannel: "dev",
      inputPublish: "true",
      sha: "a55ec9012345",
      dateStamp: "20261223",
      pkgVersion: "0.1.0-alpha.1",
    }),
  ).toThrow(/Run workflow_dispatch from the "dev" branch/);

  expect(() =>
    assertBuildManifestMatches(
      { channel: "stable", version: "0.1.0" },
      { channel: "nightly", version: "0.1.0" },
    ),
  ).toThrow(/does not match requested build/);
  expect(() =>
    assertBuildManifestMatches(
      { channel: "nightly", version: "0.1.0-nightly.20261223.ga55ec90" },
      { channel: "nightly", version: "0.1.0-nightly.20261223.ga55ec90" },
    ),
  ).not.toThrow();

  expect(() =>
    resolveReleaseContext({
      ref: "refs/tags/v0.2.0",
      refName: "v0.2.0",
      sha: "a55ec9012345",
      dateStamp: "20261223",
      pkgVersion: "0.1.0-alpha.1",
    }),
  ).toThrow(/does not match/);

  expect(() =>
    resolveReleaseContext({
      ref: "refs/heads/main",
      refName: "main",
      inputChannel: "stable",
      inputPublish: "true",
      sha: "a55ec9012345",
      dateStamp: "20261223",
      pkgVersion: "0.1.0",
    }),
  ).toThrow(/versioned v\* tag/);
});
