import { expect, test } from "bun:test";
import {
  baseSemver,
  CHANNELS,
  channelFromBranch,
  channelFromTag,
  formatChannelVersion,
  getChannelSpec,
  isPrereleaseVersion,
  isReleaseChannel,
  isValidSemver,
  parseReleaseChannel,
  RELEASE_CHANNELS,
} from "./channel";

test("release channels have distinct isolated identities for side-by-side installs", () => {
  const specs = RELEASE_CHANNELS.map((channel) => getChannelSpec(channel));
  expect(new Set(specs.map((s) => s.productName)).size).toBe(3);
  expect(new Set(specs.map((s) => s.packageName)).size).toBe(3);
  expect(new Set(specs.map((s) => s.packageSlug)).size).toBe(3);
  expect(new Set(specs.map((s) => s.userDataDirName)).size).toBe(3);
  expect(new Set(specs.map((s) => s.appId)).size).toBe(3);
  expect(new Set(specs.map((s) => s.linuxExecutable)).size).toBe(3);
  expect(new Set(specs.map((s) => s.winExecutable)).size).toBe(3);
  expect(new Set(specs.map((s) => s.macAppName)).size).toBe(3);
  expect(new Set(specs.map((s) => s.branch)).size).toBe(3);

  expect(CHANNELS.stable.productName).toBe("Bookbind");
  expect(CHANNELS.stable.badge).toBeNull();
  expect(CHANNELS.nightly.productName).toBe("Bookbind Nightly");
  expect(CHANNELS.nightly.badge).toBe("Nightly");
  expect(CHANNELS.dev.productName).toBe("Bookbind Dev");
  expect(CHANNELS.dev.badge).toBe("Dev");
});

test("parseReleaseChannel validates channel values and supports explicit fallback", () => {
  expect(isReleaseChannel("stable")).toBe(true);
  expect(isReleaseChannel("nightly")).toBe(true);
  expect(isReleaseChannel("dev")).toBe(true);
  expect(isReleaseChannel("canary")).toBe(false);

  expect(parseReleaseChannel("NIGHTLY")).toBe("nightly");
  expect(parseReleaseChannel(" dev ")).toBe("dev");
  expect(parseReleaseChannel(undefined, "stable")).toBe("stable");
  expect(parseReleaseChannel("", "stable")).toBe("stable");
  expect(() => parseReleaseChannel(undefined)).toThrow(/Missing release channel/);
  expect(() => parseReleaseChannel("canary")).toThrow(/Unknown release channel/);
  expect(() => parseReleaseChannel(42)).toThrow(/Invalid release channel/);
});

test("channelFromBranch and channelFromTag map git refs to the intended release track", () => {
  expect(channelFromBranch("main")).toBe("stable");
  expect(channelFromBranch("refs/heads/main")).toBe("stable");
  expect(channelFromBranch("feat/something")).toBe("stable");
  expect(channelFromBranch("nightly")).toBe("nightly");
  expect(channelFromBranch("refs/heads/nightly")).toBe("nightly");
  expect(channelFromBranch("dev")).toBe("dev");
  expect(channelFromBranch("refs/heads/dev")).toBe("dev");

  expect(channelFromTag("v1.0.0")).toBe("stable");
  expect(channelFromTag("refs/tags/v0.1.0-alpha.1")).toBe("stable");
  expect(channelFromTag("v0.2.0-beta.1")).toBe("nightly");
  expect(channelFromTag("v0.2.0-rc.2")).toBe("nightly");
  expect(channelFromTag("v0.2.0-nightly.20261223.ga55ec90")).toBe("nightly");
  expect(channelFromTag("nightly-latest")).toBe("nightly");
  expect(channelFromTag("nightly")).toBe("nightly");
  expect(channelFromTag("v0.2.0-dev.1")).toBe("dev");
  expect(channelFromTag("dev-latest")).toBe("dev");
  expect(channelFromTag("dev")).toBe("dev");
});

test("formatChannelVersion produces clean semver prereleases for nightly and dev builds", () => {
  expect(isValidSemver("0.1.0-alpha.1")).toBe(true);
  expect(isValidSemver("not-a-version")).toBe(false);
  expect(baseSemver("0.1.0-alpha.1")).toBe("0.1.0");
  expect(baseSemver("1.2.3")).toBe("1.2.3");

  const nightly = formatChannelVersion("0.1.0-alpha.1", "nightly", "20261223", "A55EC90");
  expect(nightly).toBe("0.1.0-nightly.20261223.ga55ec90");
  expect(isValidSemver(nightly)).toBe(true);

  const numericSha = formatChannelVersion("0.1.0", "dev", "20261223", "0123456");
  expect(numericSha).toBe("0.1.0-dev.20261223.g0123456");
  expect(isValidSemver(numericSha)).toBe(true);

  expect(() => formatChannelVersion("bad", "nightly", "20261223", "a55ec90")).toThrow(/version/i);
  expect(() => formatChannelVersion("0.1.0", "nightly", "2026-12-23", "a55ec90")).toThrow(/date/i);
  expect(() => formatChannelVersion("0.1.0", "dev", "20261223", "xyz")).toThrow(/SHA/i);

  expect(isPrereleaseVersion("1.0.0", "stable")).toBe(false);
  expect(isPrereleaseVersion("0.1.0-alpha.1", "stable")).toBe(true);
  expect(isPrereleaseVersion("0.1.0", "nightly")).toBe(true);
  expect(isPrereleaseVersion("0.1.0", "dev")).toBe(true);
});
