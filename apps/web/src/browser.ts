// This bridge is only used by the standalone loopback browser. A joining tab gets
// one ephemeral key. It cannot read the server bearer or any provider secret.
let key: Promise<CryptoKey> | undefined;
async function sessionKey() {
  const fragment = location.hash.slice(1);
  if (fragment) history.replaceState(null, "", "/");
  const joining = /^[0-9a-f]{64}$/.test(fragment);
  const handle = joining ? crypto.randomUUID() : sessionStorage.getItem("bookbind.session");
  if (!handle) throw Error("Open the one-time link printed by your Bookbind server.");
  const secret = joining
    ? await crypto.subtle.importKey(
        "raw",
        Uint8Array.fromHex(fragment),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      )
    : null;
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("bookbind-browser", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<CryptoKey>((resolve, reject) => {
      const tx = db.transaction("keys", secret ? "readwrite" : "readonly");
      const keys = tx.objectStore("keys");
      if (secret) {
        keys.clear();
        keys.put(secret, handle);
      }
      const item = keys.get(handle);
      tx.oncomplete = () => {
        if (!item.result) return reject(Error("Use a fresh Bookbind login link."));
        sessionStorage.setItem("bookbind.session", handle);
        resolve(item.result);
      };
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
export async function browserSocket(onAuthError?: (message: string) => void) {
  let material: CryptoKey;
  try {
    key ??= sessionKey();
    material = await key;
  } catch (error) {
    key = undefined;
    const message =
      error instanceof Error ? error.message : "Open the one-time link printed by your Bookbind server.";
    onAuthError?.(message);
    throw error;
  }
  const res = await fetch("/challenge", {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  const nonce = await res.text();
  if (res.status === 403) {
    key = undefined;
    const message =
      "This browser session expired or the Bookbind server restarted. Open the fresh one-time link printed by your Bookbind server.";
    onAuthError?.(message);
    throw Error(message);
  }
  if (!res.ok || !/^[a-f0-9]{48}$/.test(nonce)) throw Error("Browser session unavailable.");
  const proof = await crypto.subtle.sign("HMAC", material, new TextEncoder().encode(nonce));
  return new WebSocket(
    `ws://${location.host}/rpc`,
    `bookbind.${nonce}.${new Uint8Array(proof).toHex()}`,
  );
}
