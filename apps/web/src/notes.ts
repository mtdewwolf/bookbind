import type { Thread } from "@bookbind/core/protocol";
import type { Dispatch } from "./session";

type Draft = { baseId: string | null; text: string };
export class Notes {
  private drafts = new Map<string, Draft>();
  private timer?: ReturnType<typeof setTimeout>;
  private saving?: Promise<boolean>;
  private subscribers = new Set<() => void>();
  private stamp = 0;
  failed?: string;
  constructor(
    private projectId: string,
    private dispatch: Dispatch,
  ) {}
  subscribe = (next: () => void) => {
    this.subscribers.add(next);
    return () => {
      this.subscribers.delete(next);
    };
  };
  snapshot = () => this.stamp;
  private notify() {
    this.stamp++;
    for (const next of this.subscribers) next();
  }
  get dirty() {
    return this.drafts.size > 0;
  }
  pending(threadId: string) {
    return this.drafts.has(threadId);
  }
  text(thread: Thread) {
    return this.drafts.get(thread.id)?.text ?? thread.note?.text ?? "";
  }
  edit(thread: Thread, text: string) {
    const prior = this.drafts.get(thread.id);
    this.drafts.set(thread.id, { baseId: prior ? prior.baseId : (thread.note?.id ?? null), text });
    clearTimeout(this.timer);
    this.timer = setTimeout(this.flush, 650);
    this.notify();
  }
  flush = () => {
    clearTimeout(this.timer);
    if (!this.dirty) return Promise.resolve(true);
    this.saving ??= this.drain().finally(() => {
      this.saving = undefined;
    });
    return this.saving;
  };
  private async drain() {
    while (this.dirty) {
      const [threadId, capture] = this.drafts.entries().next().value ?? [];
      if (!threadId || !capture) break;
      try {
        const { id } = await this.dispatch({
          type: "thread.note",
          projectId: this.projectId,
          threadId,
          ...capture,
        });
        const current = this.drafts.get(threadId);
        if (current === capture) this.drafts.delete(threadId);
        else if (current) current.baseId = id;
        this.failed = undefined;
      } catch {
        this.failed = threadId;
        this.notify();
        return false;
      }
    }
    this.notify();
    return true;
  }
  async recover(thread: Thread) {
    const current = this.drafts.get(thread.id);
    if (!current || this.saving) return;
    const { id } = await this.dispatch({
      type: "thread.create",
      projectId: this.projectId,
      title: `${thread.title.slice(0, 119)} · Recovered note`,
      draft: current.text,
    });
    if (current !== this.drafts.get(thread.id)) return;
    this.drafts.delete(thread.id);
    this.failed = undefined;
    this.notify();
    return id;
  }
}
