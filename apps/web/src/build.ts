import { getChannelSpec, parseReleaseChannel } from "@bookbind/core/channel";

export const BUILD_CHANNEL = parseReleaseChannel(
  typeof __BOOKBIND_CHANNEL__ === "string" ? __BOOKBIND_CHANNEL__ : undefined,
  "stable",
);
export const BUILD_VERSION =
  typeof __BOOKBIND_VERSION__ === "string" && __BOOKBIND_VERSION__.trim()
    ? __BOOKBIND_VERSION__.trim()
    : "0.0.0-dev";
export const CHANNEL_SPEC = getChannelSpec(BUILD_CHANNEL);
