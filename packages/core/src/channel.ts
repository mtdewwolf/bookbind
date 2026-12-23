import { z } from "zod";

export const RELEASE_CHANNELS = ["stable", "nightly", "dev"] as const;
export const releaseChannel = z.enum(RELEASE_CHANNELS);
export type ReleaseChannel = z.infer<typeof releaseChannel>;

export interface ChannelSpec {
  id: ReleaseChannel;
  label: string;
  branch: "main" | "nightly" | "dev";
  productName: string;
  packageName: string;
  packageSlug: string;
  userDataDirName: string;
  appId: string;
  linuxExecutable: string;
  winExecutable: string;
  macAppName: string;
  badge: string | null;
  prerelease: boolean;
  description: string;
}

export const CHANNELS: Record<ReleaseChannel, ChannelSpec> = {
  stable: {
    id: "stable",
    label: "Stable",
    branch: "main",
    productName: "Bookbind",
    packageName: "bookbind",
    packageSlug: "Bookbind",
    userDataDirName: "Bookbind",
    appId: "com.bookbind.studio",
    linuxExecutable: "bookbind",
    winExecutable: "Bookbind.exe",
    macAppName: "Bookbind.app",
    badge: null,
    prerelease: false,
    description: "Proven, tested working features.",
  },
  nightly: {
    id: "nightly",
    label: "Nightly",
    branch: "nightly",
    productName: "Bookbind Nightly",
    packageName: "bookbind-nightly",
    packageSlug: "Bookbind-Nightly",
    userDataDirName: "Bookbind Nightly",
    appId: "com.bookbind.studio.nightly",
    linuxExecutable: "bookbind-nightly",
    winExecutable: "Bookbind-Nightly.exe",
    macAppName: "Bookbind Nightly.app",
    badge: "Nightly",
    prerelease: true,
    description: "Planned features, beta releases, and bug fixes under verification.",
  },
  dev: {
    id: "dev",
    label: "Dev",
    branch: "dev",
    productName: "Bookbind Dev",
    packageName: "bookbind-dev",
    packageSlug: "Bookbind-Dev",
    userDataDirName: "Bookbind Dev",
    appId: "com.bookbind.studio.dev",
    linuxExecutable: "bookbind-dev",
    winExecutable: "Bookbind-Dev.exe",
    macAppName: "Bookbind Dev.app",
    badge: "Dev",
    prerelease: true,
    description: "Experimental builds for prototyping and early testing.",
  },
};

export const SEMVER_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/;
const BASE_SEMVER_PATTERN = /^([0-9]+\.[0-9]+\.[0-9]+)(?:-[A-Za-z0-9.-]+)?$/;

export function isReleaseChannel(value: unknown): value is ReleaseChannel {
  return value === "stable" || value === "nightly" || value === "dev";
}

export function parseReleaseChannel(value: unknown, fallback?: ReleaseChannel): ReleaseChannel {
  if (value === undefined || value === null) {
    if (fallback) return fallback;
    throw new Error(`Missing release channel. Expected one of: ${RELEASE_CHANNELS.join(", ")}.`);
  }
  if (typeof value !== "string") {
    throw new Error(`Invalid release channel. Expected one of: ${RELEASE_CHANNELS.join(", ")}.`);
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized && fallback) return fallback;
  if (isReleaseChannel(normalized)) return normalized;
  throw new Error(
    `Unknown release channel "${value}". Expected one of: ${RELEASE_CHANNELS.join(", ")}.`,
  );
}

export function getChannelSpec(channel: ReleaseChannel): ChannelSpec {
  return CHANNELS[channel];
}

export function isValidSemver(version: string): boolean {
  return SEMVER_PATTERN.test(version);
}

export function baseSemver(version: string): string {
  const match = BASE_SEMVER_PATTERN.exec(version);
  if (!match?.[1]) throw new Error(`Invalid semantic version: ${version}`);
  return match[1];
}

export function formatChannelVersion(
  pkgVersion: string,
  channel: Exclude<ReleaseChannel, "stable">,
  dateStamp: string,
  shortSha: string,
): string {
  const base = baseSemver(pkgVersion);
  if (!/^[0-9]{8}$/.test(dateStamp)) {
    throw new Error(`Invalid date stamp "${dateStamp}". Expected YYYYMMDD.`);
  }
  if (!/^[0-9a-f]{7,12}$/i.test(shortSha)) {
    throw new Error(`Invalid commit SHA "${shortSha}". Expected 7-12 hex characters.`);
  }
  return `${base}-${channel}.${dateStamp}.g${shortSha.toLowerCase()}`;
}

export function channelFromBranch(ref: string): ReleaseChannel {
  const name = ref.trim().replace(/^refs\/heads\//, "");
  if (name === "dev") return "dev";
  if (name === "nightly") return "nightly";
  return "stable";
}

export function channelFromTag(ref: string): ReleaseChannel {
  const tag = ref.trim().replace(/^refs\/tags\//, "");
  if (tag === "dev" || tag === "dev-latest") return "dev";
  if (tag === "nightly" || tag === "nightly-latest") return "nightly";
  const withoutV = tag.startsWith("v") ? tag.slice(1) : tag;
  const dash = withoutV.indexOf("-");
  if (dash === -1) return "stable";
  const prerelease = withoutV.slice(dash + 1).toLowerCase();
  const lead = prerelease.split(/[.-]/)[0] ?? "";
  if (lead === "dev") return "dev";
  if (lead === "nightly" || lead === "beta" || lead === "rc") return "nightly";
  return "stable";
}

export function isPrereleaseVersion(version: string, channel: ReleaseChannel): boolean {
  return channel !== "stable" || version.includes("-");
}
