/**
 * Abuse limits (docs/decisions/005-abuse-limits.md). All in memory, per process.
 */

/** A fixed-window counter per key: at most `limit` hits per `windowMs`. */
export class RateLimiter {
  private readonly hits = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Count a hit; false when the key is over its limit for this window. */
  allow(key: string): boolean {
    const t = this.now();
    if (this.hits.size > 10_000) this.prune(t);
    const cur = this.hits.get(key);
    if (!cur || t - cur.start >= this.windowMs) {
      this.hits.set(key, { start: t, count: 1 });
      return this.limit > 0;
    }
    cur.count += 1;
    return cur.count <= this.limit;
  }

  /** Seconds until `key`'s window resets. */
  retryAfter(key: string): number {
    const cur = this.hits.get(key);
    return cur ? Math.max(1, Math.ceil((cur.start + this.windowMs - this.now()) / 1000)) : 1;
  }

  private prune(t: number) {
    for (const [k, v] of this.hits) if (t - v.start >= this.windowMs) this.hits.delete(k);
  }
}

/** A counting semaphore that refuses instead of queueing. */
export class Slots {
  private used = 0;

  constructor(private readonly size: number) {}

  tryAcquire(): boolean {
    if (this.used >= this.size) return false;
    this.used += 1;
    return true;
  }

  release() {
    this.used = Math.max(0, this.used - 1);
  }

  get inUse() {
    return this.used;
  }
}

/** At most one call in flight per key (payer). */
export class KeyLocks {
  private readonly held = new Set<string>();

  tryAcquire(key: string): boolean {
    const k = key.toLowerCase();
    if (this.held.has(k)) return false;
    this.held.add(k);
    return true;
  }

  release(key: string) {
    this.held.delete(key.toLowerCase());
  }
}
