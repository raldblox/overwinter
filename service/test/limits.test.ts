import { afterEach, describe, expect, it } from "vitest";
import { KeyLocks, RateLimiter, Slots } from "../src/limits.js";
import type { Provider } from "../src/providers/provider.js";
import { LocalModel } from "../src/providers/local.js";
import { ask, harness } from "./support.js";

describe("RateLimiter", () => {
  it("allows the limit per window, then refuses until the window resets", () => {
    let t = 0;
    const r = new RateLimiter(2, 1_000, () => t);
    expect([r.allow("a"), r.allow("a"), r.allow("a"), r.allow("b")]).toEqual([true, true, false, true]);
    expect(r.retryAfter("a")).toBe(1);
    t = 1_000;
    expect(r.allow("a")).toBe(true);
  });
});

describe("Slots and KeyLocks", () => {
  it("refuse instead of queueing", () => {
    const s = new Slots(1);
    expect([s.tryAcquire(), s.tryAcquire()]).toEqual([true, false]);
    s.release();
    expect(s.tryAcquire()).toBe(true);
    const k = new KeyLocks();
    expect([k.tryAcquire("0xAB"), k.tryAcquire("0xab")]).toEqual([true, false]);
    k.release("0xAb");
    expect(k.tryAcquire("0xab")).toBe(true);
  });
});

let h: Awaited<ReturnType<typeof harness>>;
afterEach(async () => h?.close());

/** A model that answers only when released, to hold a call in flight. */
function gatedModel() {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  let entered!: () => void;
  const inside = new Promise<void>((resolve) => (entered = resolve));
  const local = new LocalModel();
  const provider: Provider = {
    id: "local",
    complete: async (r) => {
      entered();
      await gate;
      return local.complete(r);
    },
  };
  return { provider, open, inside };
}

describe("limits on the service", () => {
  it("refuses a second call from the same payer while one is in flight, without charging", async () => {
    const model = gatedModel();
    h = await harness({ providers: [model.provider] });
    const url = `${h.origin}/v1/chat/completions`;
    // Two different payment routes for one agent: the escrow does not serialise by nonce.
    const first = h.pay()(url, ask("one"));
    await model.inside;
    const second = await h.pay()(url, ask("two"));
    expect(second.status).toBe(429);
    expect(((await second.json()) as { error: { code: string } }).error.code).toBe("payer_busy");
    model.open();
    expect((await first).status).toBe(200);
    expect(h.chain.paidTo(h.gateway.address)).toBe(2_000n);
    expect((await h.pay()(url, ask("three"))).status).toBe(200);
  });

  it("caps paid requests running at once across the service", async () => {
    const model = gatedModel();
    h = await harness({ providers: [model.provider], maxConcurrentPaid: 1 });
    const url = `${h.origin}/v1/chat/completions`;
    const first = h.pay({ positionId: 1n })(url, ask("one"));
    await model.inside;
    expect((await h.pay()(url, ask("two"))).status).toBe(503); // refused before the gate
    expect(h.service.metrics.get("overwinter_limit_refusals_total", { limit: "service_busy" })).toBe(1);
    model.open();
    expect((await first).status).toBe(200);
  });

  it("rate-limits a client address before looking at any payment", async () => {
    h = await harness({ rateLimitPerMinute: 2 });
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await fetch(`${h.origin}/v1/models`)).status);
    expect(statuses).toEqual([200, 200, 429]);
    const res = await fetch(`${h.origin}/v1/models`);
    expect(res.headers.get("retry-after")).toMatch(/^[0-9]+$/);
  });

  it("uses X-Forwarded-For only when told to trust the proxy", async () => {
    h = await harness({ rateLimitPerMinute: 1, trustProxy: true });
    const get = (ip: string) => fetch(`${h.origin}/v1/models`, { headers: { "X-Forwarded-For": ip } });
    expect([
      (await get("10.0.0.1")).status,
      (await get("10.0.0.2")).status,
      (await get("10.0.0.1")).status,
    ]).toEqual([200, 200, 429]);
  });
});
