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
  const [source, setSource] = useState<{ name: string; text: string }>();
  const picker = useRef<HTMLInputElement>(null);
  const { busy, run } = useAction();
  return (
    <Modal title="New scene" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const { id } = await session.dispatch({
              type: "scene.create",
              projectId,
              title: title.trim() || `Scene ${number}`,
              ...(source ? { doc: { text: source.text, marks: [] } } : {}),
            });
            onCreated(id);
          });
        }}
      >
        <label className="field">
          Scene title
          <input
            maxLength={140}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={`Scene ${number}`}
          />
        </label>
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
              if (file.size > 800000) throw Error("Choose a shorter file, up to 200,000 characters.");
              let text: string;
              try {
                text = new TextDecoder("utf-8", { fatal: true })
                  .decode(await file.arrayBuffer())
                  .replace(/\r\n?/g, "\n");
              } catch {
                throw Error("Choose a plain text or Markdown file encoded as UTF-8.");
              }
              if (!text.trim() || text.includes("\0") || text.length > 200000)
                throw Error("Import 1–200,000 characters of plain text.");
              setTitle((v) => v || file.name.replace(/\.(txt|md)$/i, "").slice(0, 140));
              setSource({ name: file.name, text });
            });
          }}
        />
        {source ? (
          <div className="row-between">
            <span className="clip">{source.name}</span>
            <Button type="button" variant="ghost" onClick={() => setSource(undefined)}>
              Remove
            </Button>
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
              Import text
            </Button>
            <p className="hint">Optional · UTF-8 text or Markdown, imported as plain text.</p>
          </div>
        )}
        <div className="action-row">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            <Plus />
            Create scene
          </Button>
        </div>
      </form>
    </Modal>
  );
}
