import type { Bridge, Notice, Request } from "@bookbind/core/protocol";
import { contextBridge, ipcRenderer } from "electron";
import type { CredentialStatus } from "./secrets";

if (!process.sandboxed || !process.contextIsolated)
  throw new Error("Bookbind requires an isolated renderer.");
const hostFlag = "--bookbind-remote-host=";
const api: Bridge & {
  remoteHost: string | null;
  onClose: (flush: () => Promise<boolean>) => () => void;
  save: (
    projectId: string,
    format: "archive" | "markdown" | "html" | "epub" | "docx" | "pdf" | "cbz",
  ) => Promise<boolean>;
  credentials: {
    status: () => Promise<CredentialStatus>;
    setGeminiKey: (key: string) => Promise<CredentialStatus>;
    clearGeminiKey: () => Promise<CredentialStatus>;
    openAuthUrl: (url: string) => Promise<boolean>;
  };
} = {
  remoteHost: process.argv.find((arg) => arg.startsWith(hostFlag))?.slice(hostFlag.length) ?? null,
  request: (input: Request) => ipcRenderer.invoke("studio:request", input),
  listen(handler) {
    const receive = (_: unknown, notice: Notice) => handler(notice);
    ipcRenderer.on("studio:notice", receive);
    return () => {
      ipcRenderer.off("studio:notice", receive);
    };
  },
  onClose(flush) {
    const request = async (_event: unknown, nonce: string) => {
      let saved = false;
      try {
        saved = await flush();
      } finally {
        ipcRenderer.send("studio:flushed", nonce, saved);
      }
    };
    ipcRenderer.on("studio:flush", request);
    return () => {
      ipcRenderer.off("studio:flush", request);
    };
  },
  save: (projectId, format) => ipcRenderer.invoke("studio:save", projectId, format),
  credentials: {
    status: () => ipcRenderer.invoke("studio:credentials:status"),
    setGeminiKey: (key) => ipcRenderer.invoke("studio:credentials:setGemini", key),
    clearGeminiKey: () => ipcRenderer.invoke("studio:credentials:clearGemini"),
    openAuthUrl: (url) => ipcRenderer.invoke("studio:credentials:openAuthUrl", url),
  },
};
contextBridge.exposeInMainWorld("bookbind", api);
