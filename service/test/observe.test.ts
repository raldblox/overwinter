import { afterEach, describe, expect, it } from "vitest";
import { jsonLogger, Metrics } from "../src/observe.js";
import { ask, harness } from "./support.js";

let h: Awaited<ReturnType<typeof harness>>;
afterEach(async () => h?.close());

const SECRET = "the launch code is 0000-tangerine";

describe("structured logs", () => {
  it("record the payment and token counts, never the prompt, answer or payment header", async () => {
    const lines: string[] = [];
    h = await harness({ logger: jsonLogger((l) => lines.push(l)) });
    const res = await h.pay({ positionId: 1n })(`${h.origin}/v1/chat/completions`, ask(SECRET));
    const answer = await res.text();
    expect(answer).toContain(SECRET); // the local model echoes it, so it was in the answer too

    const all = lines.join("\n");
    expect(all).not.toContain("tangerine");
    expect(all).not.toContain(res.headers.get("PAYMENT-RESPONSE") ?? "<none>");
    const paid = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.status === 200)!;
    expect(paid).toMatchObject({
      level: "info",
      msg: "chat completion",
      model: "overwinter-local",
      payer: h.agent.address,
      scheme: "pq-perennial",
      amount: "2000",
      transaction: res.payment?.settlement.transaction,
    });
    expect(paid.promptTokens).toBeGreaterThan(0);
    expect(paid).not.toHaveProperty("signature");
  });

  it("record the refusal reason of a payment that did not go through", async () => {
    const lines: string[] = [];
    h = await harness({ logger: jsonLogger((l) => lines.push(l)) });
    const pay = h.pay({ positionId: 1n });
    const url = `${h.origin}/v1/chat/completions`;
    // Tamper with the body after signing: the request hash no longer matches.
    const tamper: typeof fetch = (input, init) => {
      const headers = new Headers(init?.headers);
      if (headers.has("PAYMENT-SIGNATURE")) return fetch(input, { ...init, body: new Uint8Array([1, 2, 3]) });
      return fetch(input, init);
    };
    await expect(h.pay({ positionId: 1n, fetch: tamper })(url, ask("hi"))).rejects.toThrow(/refused/);
    expect(
      h.service.metrics.get("overwinter_payment_refusals_total", { reason: "invalid_pq402_request_hash" }),
    ).toBe(1);
    expect(lines.some((l) => l.includes('"error":"invalid_pq402_request_hash"'))).toBe(true);
    expect((await pay(url, ask("hi"))).status).toBe(200);
  });
});

describe("metrics", () => {
  it("count settled payments, revenue and tokens without payer labels", async () => {
    h = await harness();
    const pay = h.pay({ positionId: 1n });
    for (let i = 0; i < 2; i++) await pay(`${h.origin}/v1/chat/completions`, ask("hello"));
    const m = h.service.metrics;
    expect(m.get("overwinter_payments_settled_total", { scheme: "pq-perennial" })).toBe(2);
    expect(m.get("overwinter_revenue_atomic_total", { scheme: "pq-perennial" })).toBe(4_000n);
    expect(m.get("overwinter_requests_total", { route: "chat", status: "200" })).toBe(2);

    const text = await (await fetch(`${h.origin}/metrics`)).text();
    expect(text).toContain('overwinter_revenue_atomic_total{scheme="pq-perennial"} 4000');
    expect(text).toContain("# TYPE overwinter_payments_settled_total counter");
    expect(text.toLowerCase()).not.toContain(h.agent.address.toLowerCase());
  });

  it("renders bigint and fractional values and escapes labels", () => {
    const m = new Metrics();
    m.inc("overwinter_payment_refusals_total", { reason: 'a"b' });
    m.inc("overwinter_upstream_cost_atomic_total", { model: "x" }, 5n);
    m.inc("overwinter_upstream_cost_atomic_total", { model: "x" }, 2n);
    expect(m.render()).toContain('overwinter_payment_refusals_total{reason="a\\"b"} 1');
    expect(m.render()).toContain('overwinter_upstream_cost_atomic_total{model="x"} 7');
    expect(() => m.inc("nope")).toThrow(/unknown/);
  });
});

describe("health", () => {
  it("reports ok while the chain answers, degraded when it does not", async () => {
    h = await harness();
    const ok = await fetch(`${h.origin}/health`);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({
      status: "ok",
      chain: "ok",
      network: "eip155:9800",
      schemes: ["pq-perennial", "pq-erc20"],
      models: ["overwinter-local"],
    });
    h.chain.offline = true;
    const down = await fetch(`${h.origin}/health`);
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ status: "degraded", chain: "unreachable" });
  });
});
