/**
 * Idempotent retries (docs/decisions/002-settle-before-releasing-the-answer.md):
 * a request that repeats a paid request exactly, same payment header, method,
 * target and body, gets the same response again without running the model or
 * settling twice. Only settled responses are kept, sealed as sent, in memory.
 */
import { createHash } from "node:crypto";
import type { GateResponse } from "@pq402/server";

export function retryKey(paymentHeader: string, method: string, target: string, body: Uint8Array): string {
  return createHash("sha256")
    .update(paymentHeader)
    .update("\0")
    .update(method.toUpperCase())
    .update("\0")
    .update(target)
    .update("\0")
    .update(body)
    .digest("hex");
}

export class ResponseCache {
  private readonly done = new Map<string, { expires: number; response: GateResponse }>();
  private readonly running = new Map<string, Promise<GateResponse>>();

  constructor(
    /** How long a settled response is kept: the payment's validity plus a margin. */
    private readonly ttlMs: number,
    private readonly maxEntries = 10_000,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * The response for `key`: a kept one, the one an identical request still
   * running will produce, or a fresh one from `run`. `replayed` says whether
   * this call reused another's work.
   */
  async respond(
    key: string,
    run: () => Promise<GateResponse>,
  ): Promise<{ response: GateResponse; replayed: boolean }> {
    const t = this.now();
    const kept = this.done.get(key);
    if (kept && kept.expires > t) return { response: kept.response, replayed: true };
    if (kept) this.done.delete(key);
    const pending = this.running.get(key);
    if (pending) return { response: await pending, replayed: true };

    const p = run();
    this.running.set(key, p);
    try {
      const response = await p;
      if (response.status < 300 && response.headers["PAYMENT-RESPONSE"]) this.keep(key, response);
      return { response, replayed: false };
    } finally {
      this.running.delete(key);
    }
  }

  get size() {
    return this.done.size;
  }

  private keep(key: string, response: GateResponse) {
    const t = this.now();
    for (const [k, v] of this.done) {
      if (v.expires <= t || this.done.size >= this.maxEntries) this.done.delete(k);
      else break; // insertion order: the rest are newer
    }
    this.done.set(key, { expires: t + this.ttlMs, response });
  }
}
