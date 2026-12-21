import type { Scene } from "@bookbind/core/protocol";
import type { Dispatch } from "./session";

type Edit = Pick<Scene, "title" | "doc">;
export class Drafts {
  private draft?: Edit & { baseId: string; sceneId: string };
  private writing?: Promise<boolean>;
  private timer?: ReturnType<typeof setTimeout>;
  private status: "saved" | "pending" | "saving" | "failed" = "saved";
  private stamp = 0;
  private listeners = new Set<() => void>();
  constructor(
    private projectId: string,
    private dispatch: Dispatch,
  ) {}
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  snapshot = () => this.stamp;
  get state() {
    return this.status;
  }
  get dirty() {
    return !!this.draft;
  }
  value(scene: Scene) {
    return this.draft?.sceneId === scene.sceneId ? { ...scene, ...this.draft } : scene;
  }
  private notify() {
    this.stamp++;
    for (const fn of this.listeners) fn();
  }
  edit(scene: Scene, patch: Partial<Edit>) {
    const previous = this.draft;
    if (previous && previous.sceneId !== scene.sceneId)
      throw new Error("Finish saving this scene first.");
    this.draft = {
      baseId: previous?.baseId ?? scene.id,
      sceneId: scene.sceneId,
      title: previous?.title ?? scene.title,
      doc: previous?.doc ?? scene.doc,
      ...patch,
    };
    this.status = "pending";
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 650);
    this.notify();
  }
  flush = (): Promise<boolean> => {
    clearTimeout(this.timer);
    if (!this.draft) return Promise.resolve(true);
    this.writing ??= this.drain().finally(() => {
      this.writing = undefined;
    });
    return this.writing;
  };
  private async drain() {
    try {
      while (this.draft) {
        const captured = this.draft;
        this.status = "saving";
        this.notify();
        const result = await this.dispatch({
          type: "scene.save",
          projectId: this.projectId,
          ...captured,
        });
        if (this.draft === captured) this.draft = undefined;
        else if (this.draft) this.draft = { ...this.draft, baseId: result.id };
      }
      this.status = "saved";
      this.notify();
      return true;
    } catch {
      this.status = "failed";
      this.notify();
      return false;
    }
  }
  async copy() {
    if (!this.draft || this.writing) return;
    const captured = this.draft;
    const result = await this.dispatch({
      type: "scene.create",
      projectId: this.projectId,
      title: `${captured.title.trim().slice(0, 130) || "Scene"} (copy)`,
      doc: captured.doc,
    });
    if (captured !== this.draft) return;
    this.draft = undefined;
    this.status = "saved";
    this.notify();
    return result.id;
  }
}
