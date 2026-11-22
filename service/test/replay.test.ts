import { afterEach, describe, expect, it } from "vitest";
import type { GateResponse } from "@pq402/server";
import { ResponseCache, retryKey } from "../src/replay.js";
import type { Provider } from "../src/providers/provider.js";
import { LocalModel } from "../src/providers/local.js";
import { ask, harness, VAULT } from "./support.js";

const ok = (n: number): GateResponse => ({
  status: 200,
  headers: { "PAYMENT-RESPONSE": "x" },
  body: new Uint8Array([n]),
});

describe("ResponseCache", () => {
  it("keeps settled responses until they expire, and nothing else", async () => {
    let t = 0;
    const cache = new ResponseCache(1_000, 10, () => t);
    let runs = 0;
    const run = async () => ok(++runs);
    expect((await cache.respond("k", run)).replayed).toBe(false);
    expect(await cache.respond("k", run)).toMatchObject({
      replayed: true,
      response: { body: new Uint8Array([1]) },
    });
    t = 1_000;
    expect((await cache.respond("k", run)).replayed).toBe(false);
    expect(runs).toBe(2);

    const refused = async (): Promise<GateResponse> => ({ status: 402, headers: {}, body: new Uint8Array() });
    await cache.respond("r", refused);
    expect((await cache.respond("r", refused)).replayed).toBe(false);
  });

  it("lets an identical request wait for one still running", async () => {
    const cache = new ResponseCache(1_000);
    let release!: () => void;
    let runs = 0;
    const run = async () => {
      runs++;
      await new Promise<void>((r) => (release = r));
      return ok(7);
    };
    const a = cache.respond("k", run);
    const b = cache.respond("k", run);
    release();
    expect((await a).replayed).toBe(false);
    expect((await b).replayed).toBe(true);
    expect(runs).toBe(1);
  });

  it("drops the oldest entries past its size", async () => {
    const cache = new ResponseCache(60_000, 2);
    for (const k of ["a", "b", "c"]) await cache.respond(k, async () => ok(1));
    expect(cache.size).toBe(2);
  });

  it("keys on every part of the request", () => {
    const body = new Uint8Array([1]);
    const k = retryKey("sig", "POST", "/v1/chat/completions", body);
    expect(retryKey("sig", "post", "/v1/chat/completions", body)).toBe(k);
    expect(retryKey("sig2", "POST", "/v1/chat/completions", body)).not.toBe(k);
    expect(retryKey("sig", "POST", "/m/x/v1/chat/completions", body)).not.toBe(k);
    expect(retryKey("sig", "POST", "/v1/chat/completions", new Uint8Array([2]))).not.toBe(k);
  });
});

let h: Awaited<ReturnType<typeof harness>>;
afterEach(async () => h?.close());

describe("retrying a paid request", () => {
  it("returns the same sealed answer without running the model or paying twice", async () => {
    let calls = 0;
    const local = new LocalModel();
    const counting: Provider = { id: "local", complete: (r) => (calls++, local.complete(r)) };
    h = await harness({ providers: [counting] });

    // Capture the paid request as the client sent it, then send it again byte for byte.
    let paidRequest: { url: string; init: RequestInit } | undefined;
    const capture: typeof fetch = async (input, init) => {
      const res = await fetch(input, init);
      if (new Headers(init?.headers).has("PAYMENT-SIGNATURE"))
        paidRequest = { url: String(input), init: init! };
      return res;
    };
    const first = await h.pay({ positionId: 1n, fetch: capture })(
      `${h.origin}/v1/chat/completions`,
      ask("once"),
    );
    expect(first.status).toBe(200);

    const again = await fetch(paidRequest!.url, paidRequest!.init);
    expect(again.status).toBe(200);
    expect(again.headers.get("PAYMENT-RESPONSE")).toBe(first.headers.get("PAYMENT-RESPONSE"));
    expect(again.headers.get("content-type")).toBe("application/vnd.pq402.sealed");
    expect(calls).toBe(1);
    expect(h.chain.paidTo(h.gateway.address)).toBe(2_000n);
    expect((await h.chain.perennialPosition(VAULT, 1n)).nonce).toBe(1n);
    expect(h.service.metrics.get("overwinter_idempotent_replays_total")).toBe(1);
  });

  it("does not replay to a request with a different body", async () => {
    h = await harness();
    let paidRequest: { url: string; init: RequestInit } | undefined;
    const capture: typeof fetch = async (input, init) => {
      if (new Headers(init?.headers).has("PAYMENT-SIGNATURE"))
        paidRequest = { url: String(input), init: init! };
      return fetch(input, init);
    };
    await h.pay({ positionId: 1n, fetch: capture })(`${h.origin}/v1/chat/completions`, ask("once"));
    const altered = await fetch(paidRequest!.url, { ...paidRequest!.init, body: new Uint8Array([0]) });
    expect(altered.status).toBe(402);
    expect(h.chain.paidTo(h.gateway.address)).toBe(2_000n);
  });
});
