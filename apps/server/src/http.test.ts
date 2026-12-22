import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { Connection, call } from "@bookbind/core/client";
import WebSocket from "ws";
import { serveStudio } from "./http";

const token = "r".repeat(45);

test("the loopback RPC requires private bearer auth or a first-party browser session", async () => {
  const server = serveStudio({ path: ":memory:", token, browser: true });
  const url = server.url;
  const socket = (headers: Record<string, string>) =>
    new WebSocket(`${url.replace("http:", "ws:")}/rpc`, { headers });
  const rejected = (headers: Record<string, string>) =>
    new Promise<boolean>((resolve) => {
      const ws = socket(headers);
      ws.onopen = () => {
        resolve(false);
        ws.close();
      };
      ws.onerror = () => resolve(true);
    });
  const client = new Connection(() => socket({ Authorization: `Bearer ${token}` }));
  try {
    expect(await rejected({})).toBe(true);
    expect(await rejected({ Authorization: `Bearer ${token}`, Origin: "http://evil.test" })).toBe(true);
    const response = await fetch(server.loginUrl, { redirect: "manual" });
    expect(response.headers.get("set-cookie")).toBeNull();
    const key = response.headers.get("Location")?.split("#")[1];
    expect(key).toHaveLength(64);
    expect((await fetch(server.loginUrl, { redirect: "manual" })).status).toBe(403);
    expect(await rejected({ Origin: url, Cookie: "studio=old" })).toBe(true);
    expect(
      (
        await fetch(`${url}/challenge`, {
          method: "POST",
          headers: { Origin: "http://elsewhere.invalid" },
        })
      ).status,
    ).toBe(403);
    const challenge = await (
      await fetch(`${url}/challenge`, { method: "POST", headers: { Origin: url } })
    ).text();
    const proof = createHmac("sha256", Buffer.from(key ?? "", "hex"))
      .update(challenge)
      .digest("hex");
    const protocol = `bookbind.${challenge}.${proof}`;
    const connect = () =>
      new Promise<boolean>((resolve) => {
        const ws = new WebSocket(`${url.replace("http:", "ws:")}/rpc`, protocol, {
          headers: { Origin: url },
        });
        ws.onopen = () => {
          resolve(true);
          ws.close();
        };
        ws.onerror = () => resolve(false);
      });
    expect(await connect()).toBe(true);
    expect(await connect()).toBe(false);
    const { id } = await call(client, {
      method: "dispatch",
      command: { type: "project.create", title: "Creek", format: "Poetry" },
    });
    expect((await call(client, { method: "snapshot", projectId: id })).project.title).toBe("Creek");
    expect((await call(client, { method: "events", after: 0 }))[0]?.kind).toBe("project.create");
  } finally {
    client.close();
    server.close();
  }
});
test("unauthorized desktop HTTP requests cannot enable a web session", async () => {
  const server = serveStudio({ path: ":memory:", token });
  try {
    for (const path of ["/", "/assets/a.js", "/join/x", "/rpc?token=123", "/anything"]) {
      expect((await fetch(server.url + path)).status).toBe(403);
    }
  } finally {
    server.close();
  }
});
