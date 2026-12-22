import { expect, test } from "bun:test";
import { assetFile, isStudio, remoteEndpoint } from "./policy";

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
