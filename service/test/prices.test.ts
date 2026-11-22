import { describe, expect, it } from "vitest";
import {
  DEFAULT_PRICES,
  TOKENS_PER_MESSAGE,
  estimateInputTokens,
  formatFusd,
  parsePriceList,
  quote,
  upstreamCost,
  type ModelPrice,
} from "../src/prices.js";

const base: ModelPrice = {
  id: "m",
  provider: "local",
  inputPerMTok: 150_000n,
  outputPerMTok: 600_000n,
  maxInputTokens: 4_096,
  maxOutputTokens: 512,
  marginBps: 5_000,
  settlementFee: 600n,
  roundTo: 1_000n,
};

describe("quote", () => {
  it("prices the default model at 0.002 fUSD from its worst case", () => {
    // 4,096 × 0.15 + 512 × 0.60 per million = 921.6 → 922; × 1.5 = 1,383; + 600 gas = 1,983 → 2,000.
    expect(quote(base)).toEqual({ model: "m", upstream: 922n, amount: 2_000n });
    const local = DEFAULT_PRICES.models.find((m) => m.id === DEFAULT_PRICES.defaultModel)!;
    expect(quote(local).amount).toBe(2_000n);
  });

  it("always rounds up, never down", () => {
    expect(upstreamCost({ ...base, inputPerMTok: 1n, outputPerMTok: 0n }, 1, 0)).toBe(1n);
    // One atomic unit of cost with a 50% margin is 1.5, which rounds up to 2.
    expect(
      quote({ ...base, inputPerMTok: 1n, outputPerMTok: 0n, settlementFee: 0n, roundTo: 1n }).amount,
    ).toBe(2n);
    expect(quote({ ...base, roundTo: 1n }).amount).toBe(1_983n);
  });

  it("covers the actual cost of any call inside the caps", () => {
    const q = quote(base);
    for (const [i, o] of [
      [0, 0],
      [1, 1],
      [4_096, 0],
      [0, 512],
      [4_096, 512],
      [17, 333],
    ] as const) {
      expect(upstreamCost(base, i, o)).toBeLessThanOrEqual(q.upstream);
      expect(upstreamCost(base, i, o)).toBeLessThan(q.amount);
    }
  });

  it("grows with every input", () => {
    const q = quote(base).amount;
    expect(quote({ ...base, maxInputTokens: 100_000 }).amount).toBeGreaterThan(q);
    expect(quote({ ...base, maxOutputTokens: 4_096 }).amount).toBeGreaterThan(q);
    expect(quote({ ...base, marginBps: 20_000 }).amount).toBeGreaterThan(q);
    expect(quote({ ...base, settlementFee: 5_000n }).amount).toBeGreaterThan(q);
  });
});

describe("estimateInputTokens", () => {
  it("counts UTF-8 bytes plus a per-message allowance", () => {
    expect(estimateInputTokens([{ role: "user", content: "hello" }])).toBe(4 + 5 + TOKENS_PER_MESSAGE);
    // "é" is two bytes, "€" three: the bound is in bytes, not characters.
    expect(estimateInputTokens([{ role: "user", content: "é€" }])).toBe(4 + 5 + TOKENS_PER_MESSAGE);
    expect(estimateInputTokens([])).toBe(0);
  });
});

describe("formatFusd", () => {
  it("prints atomic amounts as fUSD", () => {
    expect(formatFusd(2_000n)).toBe("0.002");
    expect(formatFusd(1_000_000n)).toBe("1");
    expect(formatFusd(1_234_500n)).toBe("1.2345");
    expect(formatFusd(0n)).toBe("0");
  });
});

describe("parsePriceList", () => {
  const entry = {
    id: "small",
    provider: "upstream",
    upstreamModel: "gpt-4o-mini",
    inputPerMTok: "150000",
    outputPerMTok: "600000",
    maxInputTokens: 4096,
    maxOutputTokens: 512,
    marginBps: 5000,
    settlementFee: "600",
    roundTo: "1000",
  };

  it("parses a list and defaults to the first model", () => {
    const list = parsePriceList(JSON.stringify({ models: [entry] }));
    expect(list.defaultModel).toBe("small");
    expect(list.models[0]).toMatchObject({
      id: "small",
      upstreamModel: "gpt-4o-mini",
      inputPerMTok: 150_000n,
    });
    expect(quote(list.models[0]!).amount).toBe(2_000n);
  });

  it("refuses typos, bad numbers, duplicates, free models and unknown defaults", () => {
    const bad =
      (models: unknown[], extra: object = {}) =>
      () =>
        parsePriceList(JSON.stringify({ models, ...extra }));
    expect(bad([{ ...entry, inputPerMtok: "1" }])).toThrow(/unknown/);
    expect(bad([{ ...entry, inputPerMTok: "-1" }])).toThrow(/atomic/);
    expect(bad([{ ...entry, inputPerMTok: "0.5" }])).toThrow(/atomic/);
    expect(bad([{ ...entry, maxOutputTokens: 0 }])).toThrow(/maxOutputTokens/);
    expect(bad([{ ...entry, id: "../etc" }])).toThrow(/id/);
    expect(bad([entry, entry])).toThrow(/twice/);
    expect(
      bad([{ ...entry, inputPerMTok: "0", outputPerMTok: "0", settlementFee: "0", roundTo: "1" }]),
    ).toThrow(/free/);
    expect(bad([entry], { defaultModel: "other" })).toThrow(/defaultModel/);
    expect(bad([])).toThrow(/non-empty/);
  });
});
