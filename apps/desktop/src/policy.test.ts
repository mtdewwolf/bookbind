import { expect, test } from "bun:test";
import { assetFile, isStudio, isTrustedAuthUrl, remoteEndpoint, windowBounds } from "./policy";

test("only the trusted top-level studio page can invoke desktop capabilities", () => {
  expect(isStudio("bookbind://studio/")).toBe(true);
  for (const url of [
    "bookbind://studio/path",
    "bookbind://other/",
    "bookbind://studio.web/",
    "file:///studio/",
    "bookbind://studio/?spoof=1",
    "bookbind://user@studio/",
    "bookbind://studio:1/",
  ])
    expect(isStudio(url)).toBe(false);
});
test("a web asset URL cannot address a sidecar, database or home file", () => {
  expect(assetFile("bookbind://studio/assets/editor-my9w.css")).toBe("assets/editor-my9w.css");
  expect(assetFile("bookbind://studio/")).toBe("index.html");
  for (const url of [
    "bookbind://studio/../main.cjs",
    "bookbind://studio/assets/%2e%2e/preload.cjs",
    "bookbind://studio/assets/..%2fsecret.sqlite",
    "bookbind://outside/assets/main.js",
    "bookbind://studio/assets/a.js?query=1",
  ])
    expect(assetFile(url)).toBeNull();
});
test("remote hosts must use authenticated WSS without URL credentials", () => {
  expect(remoteEndpoint("wss://books.example/rpc")).toBe("wss://books.example/rpc");
  for (const url of [
    "ws://books.example/rpc",
    "wss://token@host/rpc",
    "wss://host/rpc?token=x",
    "https://host/rpc",
    "file:///tmp/a",
    "wss://host/rpc#x",
  ])
    expect(() => remoteEndpoint(url)).toThrow();
});

test("only the latest flush can authorize a close", async () => {
  const { CloseRequest } = await import("./policy");
  const close = new CloseRequest();
  const one = close.begin();
  expect(close.begin()).toBeNull();
  expect(close.complete(one)).toBe(true);
  const two = close.begin();
  expect(two).not.toBe(one);
  expect(close.complete(one)).toBe(false);
  expect(close.complete(two)).toBe(true);
  expect(close.complete(two)).toBe(false);
});

test("window bounds stay inside the display workArea so taskbars never cover controls", () => {
  expect(windowBounds({ x: 0, y: 0, width: 1280, height: 756 })).toEqual({
    x: 0,
    y: 0,
    width: 1280,
    height: 756,
    minWidth: 720,
    minHeight: 480,
  });
  expect(windowBounds({ x: 0, y: 0, width: 1920, height: 1040 })).toEqual({
    x: 240,
    y: 60,
    width: 1440,
    height: 920,
    minWidth: 720,
    minHeight: 480,
  });
  expect(windowBounds({ x: 64, y: 32, width: 1216, height: 740 })).toEqual({
    x: 64,
    y: 32,
    width: 1216,
    height: 740,
    minWidth: 720,
    minHeight: 480,
  });
  expect(windowBounds({ x: 0, y: 0, width: 640, height: 420 })).toEqual({
    x: 0,
    y: 0,
    width: 640,
    height: 420,
    minWidth: 640,
    minHeight: 420,
  });
});

test("only verified Google Antigravity OAuth URLs may open in the system browser", () => {
  expect(
    isTrustedAuthUrl(
      "https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=abc123",
    ),
  ).toBe(true);
  for (const url of [
    "https://evil.example/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=a",
    "https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fevil.example&state=a",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "https://user@accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=a",
  ]) {
    expect(isTrustedAuthUrl(url)).toBe(false);
  }
});
