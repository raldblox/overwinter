import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { DEFAULT_PRICES } from "../src/prices.js";

describe("loadConfig", () => {
  it("defaults to local mode with the default prices and no upstream", () => {
    const c = loadConfig({});
    expect(c).toMatchObject({ mode: "local", host: "127.0.0.1", port: 4020, trustProxy: false });
    expect(c.prices).toBe(DEFAULT_PRICES);
    expect(c.upstream).toBeUndefined();
    expect(c.testnet).toBeUndefined();
  });

  it("reads the upstream and keeps the key out of everything but the upstream settings", () => {
    const c = loadConfig({ UPSTREAM_BASE_URL: "https://api.example/v1", UPSTREAM_API_KEY: "sk-x" });
    expect(c.upstream).toEqual({
      baseUrl: "https://api.example/v1",
      apiKey: "sk-x",
      maxTokensField: "max_tokens",
    });
  });

  it("needs a mnemonic and a vault or escrow in testnet mode", () => {
    expect(() => loadConfig({ OVERWINTER_MODE: "testnet" })).toThrow(/GATEWAY_MNEMONIC/);
    expect(() => loadConfig({ OVERWINTER_MODE: "testnet", GATEWAY_MNEMONIC: "a b c" })).toThrow(
      /PERENNIAL_VAULT/,
    );
    const c = loadConfig({
      OVERWINTER_MODE: "testnet",
      GATEWAY_MNEMONIC: "a b c",
      PERENNIAL_VAULT: "0x496AAa4D585B97c8a26095D97Af4bBfAd473798c",
    });
    expect(c.testnet).toMatchObject({
      vault: "0x496AAa4D585B97c8a26095D97Af4bBfAd473798c",
      maxFeePerGas: 250_000_000_000n,
    });
  });

  it("refuses malformed values instead of guessing", () => {
    expect(() => loadConfig({ OVERWINTER_MODE: "prod" })).toThrow(/OVERWINTER_MODE/);
    expect(() => loadConfig({ PORT: "http" })).toThrow(/PORT/);
    expect(() => loadConfig({ UPSTREAM_TIMEOUT_MS: "500" })).toThrow(/UPSTREAM_TIMEOUT_MS/);
    expect(() =>
      loadConfig({ OVERWINTER_MODE: "testnet", GATEWAY_MNEMONIC: "a", PERENNIAL_VAULT: "0x12" }),
    ).toThrow(/address/);
  });

  it("loads a price list file", () => {
    const dir = mkdtempSync(join(tmpdir(), "overwinter-"));
    const file = join(dir, "prices.json");
    writeFileSync(
      file,
      JSON.stringify({
        models: [
          {
            id: "tiny",
            provider: "local",
            inputPerMTok: "0",
            outputPerMTok: "0",
            maxInputTokens: 100,
            maxOutputTokens: 10,
            marginBps: 0,
            settlementFee: "3000",
          },
        ],
      }),
    );
    expect(loadConfig({ OVERWINTER_PRICES: file }).prices.defaultModel).toBe("tiny");
  });
});
