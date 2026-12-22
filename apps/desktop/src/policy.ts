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
