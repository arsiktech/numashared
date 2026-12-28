// Cross-tab + in-tab exclusive mutex for durable storage Read-Modify-Write operations.
// Uses the Web Locks API (navigator.locks) when available so multiple browser tabs on the
// same origin serialize storage access without clobbering each other's writes, combined with
// an in-tab FIFO promise queue for native platforms, tests, and deterministic local ordering.

const LOCK_NAME = 'numa-shared/state/v1';

type WebLocksLike = {
  request<T>(
    name: string,
    options: { mode: 'exclusive' },
    callback: (lock: unknown) => Promise<T> | T,
  ): Promise<T>;
};

let inTabQueue: Promise<void> = Promise.resolve();

function getWebLocks(): WebLocksLike | null {
  const nav = typeof navigator !== 'undefined' ? (navigator as { locks?: unknown }) : undefined;
  const locks = nav?.locks as Partial<WebLocksLike> | undefined;
  return locks && typeof locks.request === 'function' ? (locks as WebLocksLike) : null;
}

/**
 * Runs `fn` exclusively inside the storage lock.
 * Callers must NEVER invoke `withStorageLock` re-entrantly from within `fn`, and must invoke
 * React subscribers / toasts only after the lock is released (Web Locks are non-reentrant).
 */
export function withStorageLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    const locks = getWebLocks();
    if (!locks) return fn();
    let entered = false;
    try {
      return await locks.request(LOCK_NAME, { mode: 'exclusive' }, () => {
        entered = true;
        return fn();
      });
    } catch (err) {
      // Restricted contexts (e.g. opaque-origin iframes) expose navigator.locks but reject
      // request() before entering the callback; fall back to the in-tab queue cleanly.
      if (!entered && err instanceof Error && (err.name === 'SecurityError' || err.name === 'NotSupportedError')) {
        return fn();
      }
      throw err;
    }
  };
  const next = inTabQueue.then(run, run);
  inTabQueue = next.then(() => undefined, () => undefined);
  return next;
}
