import type { Bridge, Notice, Request } from "@bookbind/core/protocol";
import { contextBridge, ipcRenderer } from "electron";

const api: Bridge & {
  onClose: (flush: () => Promise<boolean>) => () => void;
  save: (projectId: string, format: "archive" | "markdown") => Promise<boolean>;
} = {
  request: (input: Request) => ipcRenderer.invoke("studio:request", input),
  listen(handler) {
    const receive = (_: unknown, notice: Notice) => handler(notice);
    ipcRenderer.on("studio:notice", receive);
    return () => {
      ipcRenderer.off("studio:notice", receive);
    };
  },
  onClose(flush) {
    const request = async () => {
      let saved = false;
      try {
        saved = await flush();
      } finally {
        ipcRenderer.send("studio:flushed", saved);
      }
    };
    ipcRenderer.on("studio:flush", request);
    return () => {
      ipcRenderer.off("studio:flush", request);
    };
  },
  save: (projectId, format) => ipcRenderer.invoke("studio:save", projectId, format),
};
contextBridge.exposeInMainWorld("bookbind", api);
