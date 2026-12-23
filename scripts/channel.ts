import { version as packageVersion } from "../package.json";
import {
  channelFromBranch,
  channelFromTag,
  formatChannelVersion,
  getChannelSpec,
  isPrereleaseVersion,
  isValidSemver,
  parseReleaseChannel,
  type ReleaseChannel,
} from "../packages/core/src/channel";

export interface BuildOptions {
  channel: ReleaseChannel;
  version: string;
}

export interface ReleaseContext {
  channel: ReleaseChannel;
  channelBranch: "main" | "nightly" | "dev";
  version: string;
  releaseTag: string;
  productName: string;
  packageSlug: string;
  prerelease: boolean;
  rolling: boolean;
  shouldPublish: boolean;
  linuxDir: string;
  linuxExe: string;
  winDir: string;
  winExe: string;
  macApp: string;
  macExe: string;
}

function readFlag(argv: string[], name: string): string | undefined {
  const prefix = `${name}=`;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === name) {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error(`Missing value for ${name}.`);
      }
      return next;
    }
    if (arg?.startsWith(prefix)) {
      const value = arg.slice(prefix.length);
      if (!value) throw new Error(`Missing value for ${name}.`);
      return value;
    }
  }
  return undefined;
}

export function stripChannelFlags(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === "--channel" || arg === "--version") {
      i++;
      continue;
    }
    if (arg.startsWith("--channel=") || arg.startsWith("--version=")) continue;
    out.push(arg);
  }
  return out;
}

export function resolveBuildOptions(
  argv: string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
  defaultVersion: string = packageVersion,
): BuildOptions {
  const rawChannel = readFlag(argv, "--channel") ?? env.BOOKBIND_CHANNEL;
  const channel = parseReleaseChannel(rawChannel, "stable");
  const version = (readFlag(argv, "--version") ?? env.BOOKBIND_VERSION ?? defaultVersion).trim();
  if (!isValidSemver(version)) {
    throw new Error(`Invalid build version: ${version}`);
  }
  return { channel, version };
}

export function resolveCiContext(
  env: Record<string, string | undefined> = process.env,
  defaultVersion: string = packageVersion,
) {
  const targetRef =
    env.GITHUB_BASE_REF?.trim() || env.GITHUB_REF_NAME?.trim() || env.GITHUB_REF?.trim() || "main";
  const channel = channelFromBranch(targetRef);
  const spec = getChannelSpec(channel);
  return {
    channel,
    version: defaultVersion,
    productName: spec.productName,
    packageSlug: spec.packageSlug,
    linuxDir: `${spec.packageSlug}-linux-x64`,
    linuxExe: spec.linuxExecutable,
  };
}

export function utcDateStamp(now: Date = new Date()): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  const day = String(now.getUTCDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

export function resolveReleaseContext(input: {
  eventName?: string;
  ref: string;
  refName: string;
  inputChannel?: string;
  inputPublish?: string;
  inputRef?: string;
  sha: string;
  dateStamp: string;
  pkgVersion: string;
}): ReleaseContext {
  const isVersionTag =
    (input.eventName === undefined || input.eventName === "push") && input.ref.startsWith("refs/tags/v");
  let channel: ReleaseChannel;
  let version: string;
  let releaseTag: string;
  let rolling: boolean;
  let shouldPublish: boolean;

  if (isVersionTag) {
    const expected = `v${input.pkgVersion}`;
    if (input.refName !== expected) {
      throw new Error(`Tag ${input.refName} does not match package.json version ${expected}.`);
    }
    channel = channelFromTag(input.refName);
    version = input.pkgVersion;
    releaseTag = input.refName;
    rolling = false;
    shouldPublish = true;
  } else {
    channel = parseReleaseChannel(input.inputChannel, "nightly");
    shouldPublish = input.inputPublish === "true";
    if (shouldPublish && channel === "stable") {
      throw new Error("Stable releases must be published from a versioned v* tag on main.");
    }
    const specForCheck = getChannelSpec(channel);
    if (
      shouldPublish &&
      input.eventName === "workflow_dispatch" &&
      !input.inputRef?.trim() &&
      input.refName &&
      input.refName !== specForCheck.branch
    ) {
      throw new Error(
        `Run workflow_dispatch from the "${specForCheck.branch}" branch to publish the ${channel} channel (current ref: "${input.refName}").`,
      );
    }
    version =
      channel === "stable"
        ? input.pkgVersion
        : formatChannelVersion(input.pkgVersion, channel, input.dateStamp, input.sha.slice(0, 7));
    releaseTag = channel === "stable" ? `v${input.pkgVersion}` : `${channel}-latest`;
    rolling = channel !== "stable";
  }

  const spec = getChannelSpec(channel);
  return {
    channel,
    channelBranch: spec.branch,
    version,
    releaseTag,
    productName: spec.productName,
    packageSlug: spec.packageSlug,
    prerelease: isPrereleaseVersion(version, channel),
    rolling,
    shouldPublish,
    linuxDir: `${spec.packageSlug}-linux-x64`,
    linuxExe: spec.linuxExecutable,
    winDir: `${spec.packageSlug}-win32-x64`,
    winExe: spec.winExecutable,
    macApp: spec.macAppName,
    macExe: spec.productName,
  };
}

export function assertBuildManifestMatches(
  manifest: { channel?: unknown; version?: unknown },
  expected: BuildOptions,
): void {
  if (manifest.channel !== expected.channel || manifest.version !== expected.version) {
    throw new Error(
      `Existing dist/desktop/package.json (${String(manifest.channel)} v${String(manifest.version)}) does not match requested build (${expected.channel} v${expected.version}). Rebuild without --skip-build.`,
    );
  }
}

function formatOutputs(values: Record<string, string | boolean>): string {
  return Object.entries(values)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join("\n");
}

if (import.meta.main) {
  const mode = process.argv[2];
  if (mode === "ci-env") {
    const ctx = resolveCiContext();
    console.log(
      formatOutputs({
        channel: ctx.channel,
        version: ctx.version,
        product_name: ctx.productName,
        package_slug: ctx.packageSlug,
        linux_dir: ctx.linuxDir,
        linux_exe: ctx.linuxExe,
      }),
    );
  } else if (mode === "release-env") {
    const sha = (process.env.BOOKBIND_SHA || process.env.GITHUB_SHA || "").trim();
    const ctx = resolveReleaseContext({
      eventName: process.env.GITHUB_EVENT_NAME,
      ref: process.env.GITHUB_REF ?? "",
      refName: process.env.GITHUB_REF_NAME ?? "",
      inputChannel: process.env.BOOKBIND_INPUT_CHANNEL,
      inputPublish: process.env.BOOKBIND_INPUT_PUBLISH,
      inputRef: process.env.BOOKBIND_INPUT_REF,
      sha,
      dateStamp: process.env.BOOKBIND_DATE_STAMP?.trim() || utcDateStamp(),
      pkgVersion: packageVersion,
    });
    console.log(
      formatOutputs({
        channel: ctx.channel,
        channel_branch: ctx.channelBranch,
        version: ctx.version,
        release_tag: ctx.releaseTag,
        product_name: ctx.productName,
        package_slug: ctx.packageSlug,
        prerelease: ctx.prerelease,
        rolling: ctx.rolling,
        should_publish: ctx.shouldPublish,
        linux_dir: ctx.linuxDir,
        linux_exe: ctx.linuxExe,
        win_dir: ctx.winDir,
        win_exe: ctx.winExe,
        mac_app: ctx.macApp,
        mac_exe: ctx.macExe,
      }),
    );
  } else {
    throw new Error(`Unknown command "${mode ?? ""}". Expected "ci-env" or "release-env".`);
  }
}
