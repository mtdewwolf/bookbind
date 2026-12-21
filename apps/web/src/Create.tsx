import { type ImportResult, importManuscript, MAX_IMPORT_BYTES } from "@bookbind/core/import";
import type { Thread } from "@bookbind/core/protocol";
import { FileUp, GitBranch, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { Modal, useAction } from "./common";
import { session } from "./session";
import { Button } from "./ui/button";

type CreateProps = { projectId: string; onCreated: (id: string) => void; onClose: () => void };

export function NewThread({ projectId, parent, onCreated, onClose }: { parent?: Thread } & CreateProps) {
  const [title, setTitle] = useState("");
  const [branch, setBranch] = useState(false);
  const { busy, run } = useAction();
  return (
    <Modal
      title="New creative thread"
      description="Give this conversation a name. You can choose a model before you send the first note."
      onClose={onClose}
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const { id } = await session.dispatch({
              type: "thread.create",
              projectId,
              title: title.trim() || "Story development",
              ...(branch && parent ? { parentId: parent.id } : {}),
            });
            onCreated(id);
          });
        }}
      >
        <label className="field">
          Thread name
          <input
            maxLength={140}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Story development"
          />
        </label>
        {parent && (
          <label className="inline-check">
            <input type="checkbox" checked={branch} onChange={(e) => setBranch(e.target.checked)} />
            <GitBranch size={15} />
            Branch from “{parent.title}”
          </label>
        )}
        {branch && (
          <p className="hint">
            A branch uses the same model and can refer back to earlier messages. Later conversations stay
            separate.
          </p>
        )}
        <div className="action-row">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            <Plus />
            Create thread
          </Button>
        </div>
      </form>
    </Modal>
  );
}
export function NewScene({ projectId, number, onCreated, onClose }: { number: number } & CreateProps) {
  const [title, setTitle] = useState("");
  const [source, setSource] = useState<{ name: string; imported: ImportResult }>();
  const [importedCount, setImportedCount] = useState(0);
  const [firstImportedId, setFirstImportedId] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const { busy, run } = useAction();
  const importedScenes = source?.imported.scenes ?? [];
  const multiScene = importedScenes.length > 1;
  const remainingScenes = importedScenes.length - importedCount;
  const totalWords = importedScenes.reduce((sum, item) => sum + item.words, 0);
  return (
    <Modal title="New scene" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            if (source && multiScene) {
              let firstId = firstImportedId;
              let done = importedCount;
              for (const item of source.imported.scenes.slice(done)) {
                const { id } = await session.dispatch({
                  type: "scene.create",
                  projectId,
                  title: item.title,
                  doc: item.doc,
                });
                if (!firstId) {
                  firstId = id;
                  setFirstImportedId(id);
                }
                done++;
                setImportedCount(done);
              }
              if (firstId) onCreated(firstId);
              return;
            }
            const single = source?.imported.scenes[0];
            const { id } = await session.dispatch({
              type: "scene.create",
              projectId,
              title: title.trim() || single?.title || `Scene ${number}`,
              ...(single ? { doc: single.doc } : {}),
            });
            onCreated(id);
          });
        }}
      >
        {!multiScene && (
          <label className="field">
            Scene title
            <input
              maxLength={140}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={`Scene ${number}`}
            />
          </label>
        )}
        <input
          hidden
          type="file"
          ref={picker}
          aria-label="Import scene file"
          accept=".txt,.md,text/plain,text/markdown"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            run(async () => {
              if (file.size > MAX_IMPORT_BYTES)
                throw Error("Choose a shorter file, up to 2 MB of UTF-8 text or Markdown.");
              let raw: string;
              try {
                raw = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
              } catch {
                throw Error("Choose a plain text or Markdown file encoded as UTF-8.");
              }
              const fallbackTitle =
                file.name
                  .replace(/\.(txt|md)$/i, "")
                  .trim()
                  .slice(0, 140) || `Scene ${number}`;
              const imported = importManuscript(raw, { fallbackTitle });
              if (imported.scenes.every((item) => !item.doc.text.trim()))
                throw Error("This file contained no importable text.");
              if (imported.scenes.length === 1) {
                setTitle((v) => v || imported.scenes[0]?.title || fallbackTitle);
              }
              setSource({ name: file.name, imported });
              setImportedCount(0);
              setFirstImportedId("");
            });
          }}
        />
        {source ? (
          <div className="stack tight">
            <div className="row-between">
              <span className="clip">
                {source.name} · {importedScenes.length}{" "}
                {importedScenes.length === 1 ? "scene" : "scenes"} ({totalWords} words)
              </span>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setSource(undefined);
                  setImportedCount(0);
                  setFirstImportedId("");
                }}
              >
                Remove
              </Button>
            </div>
            {importedCount > 0 && remainingScenes > 0 && (
              <p className="hint">
                Imported {importedCount} of {importedScenes.length} scenes. Retry to import the remaining{" "}
                {remainingScenes}.
              </p>
            )}
            {source.imported.warnings.map((warning) => (
              <p className="hint" key={warning}>
                {warning}
              </p>
            ))}
          </div>
        ) : (
          <div>
            <Button
              disabled={busy}
              type="button"
              variant="outline"
              onClick={() => picker.current?.click()}
            >
              <FileUp />
              Import Markdown or text
            </Button>
            <p className="hint">
              Optional · UTF-8 Markdown or text. Preserves bold/italic, splits # headings into scenes,
              and strips HTML/scripts safely.
            </p>
          </div>
        )}
        <div className="action-row">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            <Plus />
            {multiScene
              ? importedCount > 0
                ? `Resume import (${remainingScenes} left)`
                : `Import ${importedScenes.length} scenes`
              : "Create scene"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
