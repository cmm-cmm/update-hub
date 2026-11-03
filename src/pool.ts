export class PoolControl {
  paused = false;
  private listeners = new Set<() => void>();
  constructor(public limit: number) {}
  changed(): void { for (const notify of [...this.listeners]) notify(); }
  subscribe(notify: () => void): () => void { this.listeners.add(notify); return () => { this.listeners.delete(notify); }; }
}
export interface PoolOptions<T> { control: PoolControl; priority?: (item: T) => number; eligible?: (item: T) => boolean }
/** Bounded jobs, live dispatch controls and one writer per package manager. */
export async function pool<T>(items: T[], workers: number, resource: (item: T) => string | undefined,
  job: (item: T) => Promise<void>, signal?: AbortSignal, options?: PoolOptions<T>): Promise<void> {
  if (!Number.isInteger(workers) || workers < 1) throw new Error('Invalid worker count');
  const pending = [...items];
  const busy = new Set<string>();
  const running = new Set<Promise<void>>();
  let failure: unknown;
  while ((pending.length && !signal?.aborted && !failure) || running.size) {
    if (options?.eligible) for (let i = pending.length - 1; i >= 0; i--) if (!options.eligible(pending[i])) pending.splice(i, 1);
    if (options?.priority) pending.sort((a, b) => options.priority!(b) - options.priority!(a));
    while (!signal?.aborted && !failure && !options?.control.paused && running.size < (options?.control.limit ?? workers)) {
      const index = pending.findIndex(item => !resource(item) || !busy.has(resource(item)!));
      if (index < 0) break;
      const item = pending.splice(index, 1)[0];
      const key = resource(item);
      if (key) busy.add(key);
      const task = Promise.resolve().then(() => job(item)).catch(error => { failure = error; }).finally(() => {
        if (key) busy.delete(key);
        running.delete(task);
      });
      running.add(task);
    }
    if (options && (running.size || pending.length && !signal?.aborted && !failure)) {
      await new Promise<void>(resolve => {
        const finish = () => { unsubscribe(); signal?.removeEventListener('abort', finish); resolve(); };
        const unsubscribe = options.control.subscribe(finish);
        signal?.addEventListener('abort', finish, { once: true });
        if (running.size) void Promise.race(running).then(finish);
      });
    } else if (running.size) await Promise.race(running);
    else break;
  }
  if (failure) throw failure;
}
