export type QueueLane = "synthesis" | "author" | "task";

/**
 * Lightweight async per-key lock preventing concurrent state mutations on the
 * same thread or orchestration batch.
 */
export class KeyedLock<K = string> {
  private readonly tails = new Map<K, Promise<void>>();

  async run<T>(key: K, fn: () => Promise<T> | T): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => next);
    this.tails.set(key, chained);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.tails.get(key) === chained) {
        this.tails.delete(key);
      }
    }
  }
}

type PressureState =
  | { readonly phase: "healthy" }
  | {
      readonly phase: "recovering";
      readonly blockedUntil: number;
      readonly backoffMs: number;
      readonly reducedAt: number;
    };

const RATE_LIMIT_RE = /\b(?:429|529|rate[_ -]?limit|too many requests|overloaded|quota)\b/i;
const RETRY_AFTER_SECONDS_RE = /retry[-_ ]?after[:\s=]+(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds)?/i;

export function isRateLimitError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return RATE_LIMIT_RE.test(message);
}

export function parseRetryAfterMs(error: unknown): number | undefined {
  if (typeof error === "object" && error !== null && "retryAfterMs" in error) {
    const val = (error as { retryAfterMs?: unknown }).retryAfterMs;
    if (typeof val === "number" && Number.isFinite(val) && val > 0) return Math.round(val);
  }
  const message = error instanceof Error ? error.message : String(error ?? "");
  const match = RETRY_AFTER_SECONDS_RE.exec(message);
  if (!match?.[1]) return undefined;
  const numeric = Number(match[1]);
  if (!Number.isFinite(numeric) || numeric <= 0) return undefined;
  const unit = match[2]?.toLowerCase();
  return unit === "ms" ? Math.round(numeric) : Math.round(numeric * 1000);
}

/**
 * Adaptive per-provider launch governor adapted from t3code's DelegateLaunches
 * pressure state machine. Smoothly backs off a single provider on 429/overload
 * without stalling unrelated providers or failing a parallel team batch.
 */
export class ProviderRateGovernor {
  private readonly states = new Map<string, PressureState>();

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly baseBackoffMs = 1500,
    private readonly maxBackoffMs = 15_000,
  ) {}

  recordRateLimit(providerKey: string, retryAfterMs?: number): void {
    const at = this.now();
    const current = this.states.get(providerKey);
    const nextBackoff =
      retryAfterMs !== undefined && retryAfterMs > 0
        ? Math.min(this.maxBackoffMs, retryAfterMs)
        : current?.phase === "recovering"
          ? Math.min(this.maxBackoffMs, current.backoffMs * 2)
          : this.baseBackoffMs;
    const until = Math.max(current?.phase === "recovering" ? current.blockedUntil : 0, at + nextBackoff);
    this.states.set(providerKey, {
      phase: "recovering",
      blockedUntil: until,
      backoffMs: nextBackoff,
      reducedAt: at,
    });
  }

  recordSuccess(providerKey: string): void {
    const current = this.states.get(providerKey);
    if (!current || current.phase === "healthy") return;
    if (this.now() >= current.blockedUntil) {
      this.states.set(providerKey, { phase: "healthy" });
    }
  }

  delayMs(providerKey: string): number {
    const current = this.states.get(providerKey);
    if (!current || current.phase === "healthy") return 0;
    return Math.max(0, current.blockedUntil - this.now());
  }

  async waitTurn(providerKey: string, signal: AbortSignal): Promise<void> {
    // Loop until blockedUntil has actually elapsed, preventing thundering-herd
    // stampedes if another concurrent worker extended the backoff window.
    for (;;) {
      const wait = this.delayMs(providerKey);
      if (wait <= 0) return;
      const jitter = Math.min(250, Math.floor(Math.random() * 150));
      await sleepAbortable(wait + jitter, signal);
    }
  }
}

export function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

interface ScheduledTask {
  readonly id: string;
  readonly lane: QueueLane;
  readonly enqueuedAt: number;
  readonly abort: AbortController;
  readonly execute: (signal: AbortSignal) => Promise<void>;
  readonly resolve: () => void;
  readonly done: Promise<void>;
  started: boolean;
}

const LANE_PRIORITY: Record<QueueLane, number> = {
  synthesis: 0,
  author: 1,
  task: 2,
};

/**
 * Bounded, fair lane-ordered work queue so multi-partner orchestration batches
 * and Deep multi-pass runs queue smoothly instead of failing on a hard 4-slot cap.
 */
export class RunScheduler {
  private readonly active = new Map<string, ScheduledTask>();
  private readonly queued: ScheduledTask[] = [];
  private closed = false;

  constructor(private readonly maxConcurrent = 4) {}

  get activeCount(): number {
    return this.active.size;
  }

  get queuedCount(): number {
    return this.queued.length;
  }

  get pendingCount(): number {
    return this.active.size + this.queued.length;
  }

  has(id: string): boolean {
    return this.active.has(id) || this.queued.some((item) => item.id === id);
  }

  enqueue(id: string, lane: QueueLane, execute: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (this.closed) return Promise.resolve();
    const abort = new AbortController();
    let resolve!: () => void;
    const done = new Promise<void>((res) => {
      resolve = res;
    });
    const entry: ScheduledTask = {
      id,
      lane,
      enqueuedAt: Date.now(),
      abort,
      execute,
      resolve,
      done,
      started: false,
    };
    this.queued.push(entry);
    this.pump();
    return done;
  }

  cancel(id: string): boolean {
    const queuedIndex = this.queued.findIndex((item) => item.id === id);
    if (queuedIndex >= 0) {
      const [removed] = this.queued.splice(queuedIndex, 1);
      if (removed) {
        removed.abort.abort();
        removed.resolve();
      }
      return true;
    }
    const running = this.active.get(id);
    if (running) {
      running.abort.abort();
      return true;
    }
    return false;
  }

  async idle(): Promise<void> {
    while (this.active.size > 0 || this.queued.length > 0) {
      const promises = [
        ...Array.from(this.active.values(), (item) => item.done),
        ...this.queued.map((item) => item.done),
      ];
      await Promise.all(promises);
    }
  }

  close(): void {
    this.closed = true;
    while (this.queued.length > 0) {
      const item = this.queued.shift();
      if (item) {
        item.abort.abort();
        item.resolve();
      }
    }
    for (const item of this.active.values()) {
      item.abort.abort();
    }
  }

  private pickNext(): ScheduledTask | undefined {
    if (this.queued.length === 0) return undefined;
    const now = Date.now();
    // Age-based anti-starvation: promote any task waiting >= 2000ms so sustained
    // high-priority traffic cannot starve queued partner branches indefinitely.
    const effectivePriority = (item: ScheduledTask) =>
      now - item.enqueuedAt >= 2000 ? 0 : LANE_PRIORITY[item.lane];
    let bestIndex = 0;
    for (let i = 1; i < this.queued.length; i++) {
      const candidate = this.queued[i];
      const best = this.queued[bestIndex];
      if (!candidate || !best) continue;
      const candPrio = effectivePriority(candidate);
      const bestPrio = effectivePriority(best);
      if (candPrio < bestPrio || (candPrio === bestPrio && candidate.enqueuedAt < best.enqueuedAt)) {
        bestIndex = i;
      }
    }
    const [picked] = this.queued.splice(bestIndex, 1);
    return picked;
  }

  private pump(): void {
    if (this.closed) return;
    while (this.active.size < this.maxConcurrent && this.queued.length > 0) {
      const next = this.pickNext();
      if (!next) break;
      if (next.abort.signal.aborted) {
        next.resolve();
        continue;
      }
      next.started = true;
      this.active.set(next.id, next);
      void Promise.resolve()
        .then(() => next.execute(next.abort.signal))
        .catch(() => {})
        .finally(() => {
          this.active.delete(next.id);
          next.resolve();
          this.pump();
        });
    }
  }
}
