import { afterEach, describe, expect, it } from "vitest";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { ask, harness, VAULT } from "./support.js";
import type { CompletionBody } from "../src/chat.js";

let h: Awaited<ReturnType<typeof harness>>;
afterEach(async () => h?.close());

describe("paid chat completions", () => {
  it("answers an unpaid call with 402, a per-call price and both schemes", async () => {
    h = await harness();
    const res = await fetch(`${h.origin}/v1/chat/completions`, {
      method: "POST",
      headers: { "PQ402-Probe": "1" },
    });
    expect(res.status).toBe(402);
    const required = decodePaymentRequiredHeader(res.headers.get("PAYMENT-REQUIRED")!);
    expect(required.accepts.map((a) => a.scheme)).toEqual(["pq-perennial", "pq-erc20"]);
    expect(required.accepts.every((a) => a.amount === "2000")).toBe(true);
    expect(required.accepts[0]!.payTo).toBe(h.gateway.address);
    expect(required.extensions?.["pq402-sealing"]).toBeDefined();
  });

  it("pays from a Perennial position, settles, and returns a sealed answer the agent opens", async () => {
    h = await harness();
    const res = await h.pay({ positionId: 1n })(
      `${h.origin}/v1/chat/completions`,
      ask("What is 500 fUSD worth?"),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as CompletionBody;
    expect(body.object).toBe("chat.completion");
    expect(body.model).toBe("overwinter-local");
    expect(body.choices[0]!.message.content).toContain("What is 500 fUSD worth?");
    expect(body.overwinter.price).toBe("2000");
    expect(res.payment?.requirements.scheme).toBe("pq-perennial");
    expect(res.payment?.requestSealed).toBe(true);
    expect(res.payment?.receipt).toBeDefined();
    expect(res.payment?.settlement.transaction).toMatch(/^0x[0-9a-f]{64}$/);
    expect(h.chain.paidTo(h.gateway.address)).toBe(2_000n);
    expect((await h.chain.perennialPosition(VAULT, 1n)).buffer).toBe(8_000n);
  });

  it("pays from the escrow when no position is given", async () => {
    h = await harness();
    const res = await h.pay()(`${h.origin}/v1/chat/completions`, ask("hi"));
    expect(res.status).toBe(200);
    expect(res.payment?.requirements.scheme).toBe("pq-erc20");
    expect(await h.chain.escrowBalance("0x00000000000000000000000000000000000000e5", h.agent.address)).toBe(
      998_000n,
    );
  });

  it("serves each model on its own base path", async () => {
    h = await harness();
    const res = await h.pay({ positionId: 1n })(
      `${h.origin}/m/overwinter-local/v1/chat/completions`,
      ask("hello", { model: "overwinter-local" }),
    );
    expect(res.status).toBe(200);
  });

  it("charges nothing for a request it refuses", async () => {
    h = await harness();
    const pay = h.pay({ positionId: 1n });
    const url = `${h.origin}/v1/chat/completions`;
    const refused = [
      await pay(url, ask("hi", { model: "small" })), // wrong route for the model
      await pay(url, ask("hi", { stream: true })),
      await pay(url, ask("x".repeat(5_000))), // over 4,096 input tokens by the byte bound
      await pay(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{" }),
    ];
    expect(refused.map((r) => r.status)).toEqual([400, 400, 400, 400]);
    const codes = await Promise.all(
      refused.map(async (r) => ((await r.json()) as { error: { code: string } }).error.code),
    );
    expect(codes).toEqual(["model_mismatch", "unsupported", "context_length_exceeded", "invalid_request"]);
    expect(h.chain.paidTo(h.gateway.address)).toBe(0n);
    expect((await h.chain.perennialPosition(VAULT, 1n)).buffer).toBe(10_000n);
  });

  it("lets the agent pay again straight after a refused call", async () => {
    h = await harness();
    const pay = h.pay({ positionId: 1n });
    const url = `${h.origin}/v1/chat/completions`;
    expect((await pay(url, ask("hi", { stream: true }))).status).toBe(400);
    // Same position nonce as the refused payment, which was never settled.
    expect((await pay(url, ask("hi"))).status).toBe(200);
  });

  it("charges nothing when the model fails", async () => {
    h = await harness({
      providers: [
        {
          id: "local",
          complete: async () => {
            throw new Error("boom");
          },
        },
      ],
    });
    const res = await h.pay({ positionId: 1n })(`${h.origin}/v1/chat/completions`, ask("hi"));
    expect(res.status).toBe(502);
    expect(h.chain.paidTo(h.gateway.address)).toBe(0n);
  });

  it("caps max_tokens at the model's limit instead of refusing", async () => {
    h = await harness();
    const res = await h.pay({ positionId: 1n })(
      `${h.origin}/v1/chat/completions`,
      ask("hi", { max_tokens: 100_000 }),
    );
    expect(((await res.json()) as CompletionBody).overwinter.maxOutputTokens).toBe(512);
  });

  it("refuses a position that cannot pay, before running the model", async () => {
    h = await harness();
    h.chain.openPosition(VAULT, 2n, h.agent.address, 1_000n); // half a call
    await expect(h.pay({ positionId: 2n })(`${h.origin}/v1/chat/completions`, ask("hi"))).rejects.toThrow(
      /insufficient_funds|payment not made/,
    );
    expect(h.chain.paidTo(h.gateway.address)).toBe(0n);
  });

  it("lists models with their price and base path, free", async () => {
    h = await harness();
    const res = await fetch(`${h.origin}/v1/models`);
    expect(res.status).toBe(200);
    const list = (await res.json()) as { data: { id: string; overwinter: Record<string, unknown> }[] };
    expect(list.data[0]).toMatchObject({
      id: "overwinter-local",
      overwinter: { default: true, baseUrl: "/m/overwinter-local/v1", price: "2000", priceFusd: "0.002" },
    });
  });

  it("refuses an oversized body with 413", async () => {
    h = await harness({ maxBodyBytes: 1024 });
    const res = await fetch(`${h.origin}/v1/chat/completions`, { method: "POST", body: "x".repeat(2048) });
    expect(res.status).toBe(413);
  });
});
