export const studio = "bookbind://studio/";
export function isStudio(url: string) {
  return url === studio;
}
export function assetFile(url: string) {
  if (isStudio(url)) return "index.html";
  const file = url.slice(studio.length);
  if (!url.startsWith(studio) || !/^assets\/[A-Za-z0-9._-]+\.(?:js|css|woff2|svg|png)$/.test(file))
    return null;
  return file;
}
export function remoteEndpoint(raw: string) {
  const url = new URL(raw);
  if (
    url.protocol !== "wss:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/rpc"
  ) {
    throw new Error(
      "The remote address must be wss://<host>/rpc with no query, fragment or credentials.",
    );
  }
  return url.href;
}

export type DisplayRect = { x: number; y: number; width: number; height: number };

export function windowBounds(workArea: DisplayRect) {
  const safeWidth = Math.max(320, Math.floor(workArea.width));
  const safeHeight = Math.max(320, Math.floor(workArea.height));
  const width = Math.min(1440, safeWidth);
  const height = Math.min(920, safeHeight);
  const minWidth = Math.min(720, width);
  const minHeight = Math.min(480, height);
  const x = Math.round(workArea.x + Math.max(0, (safeWidth - width) / 2));
  const y = Math.round(workArea.y + Math.max(0, (safeHeight - height) / 2));
  return { x, y, width, height, minWidth, minHeight };
}

export function isTrustedAuthUrl(raw: string): boolean {
  if (raw.length > 4096 || /\s/.test(raw)) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.origin === "https://accounts.google.com" &&
    (url.pathname === "/o/oauth2/auth" || url.pathname === "/o/oauth2/v2/auth") &&
    !url.username &&
    !url.password &&
    !url.hash &&
    url.searchParams.get("response_type") === "code" &&
    url.searchParams.get("redirect_uri") === "https://antigravity.google/oauth-callback" &&
    Boolean(url.searchParams.get("state"))
  );
}

export class CloseRequest {
  private pending: string | null = null;
  begin() {
    if (this.pending) return null;
    this.pending = crypto.randomUUID();
    return this.pending;
  }
  complete(token: unknown) {
    if (!this.pending || this.pending !== token) return false;
    this.pending = null;
    return true;
  }
}
