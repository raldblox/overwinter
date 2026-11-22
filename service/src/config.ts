/**
 * Configuration from environment variables. Every variable is listed in
 * `.env.example`. Secrets (`GATEWAY_MNEMONIC`, `UPSTREAM_API_KEY`) are read
 * here and passed on; they are never logged.
 */
import { readFileSync } from "node:fs";
import type { Hex } from "@pq402/core";
import { isAddress } from "viem";
import { DEFAULT_PRICES, parsePriceList, type PriceList } from "./prices.js";

export interface Config {
  mode: "local" | "testnet";
  host: string;
  port: number;
  prices: PriceList;
  upstream?: {
    baseUrl: string;
    apiKey?: string;
    maxTokensField: "max_tokens" | "max_completion_tokens";
  };
  upstreamTimeoutMs: number;
  maxBodyBytes: number;
  maxMessages: number;
  rateLimitPerMinute: number;
  maxConcurrentPaid: number;
  trustProxy: boolean;
  testnet?: {
    mnemonic: string;
    vault?: Hex;
    escrow?: Hex;
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
  };
}

type Env = Record<string, string | undefined>;

const GWEI = 1_000_000_000n;

function str(env: Env, name: string): string | undefined {
  const v = env[name]?.trim();
  return v ? v : undefined;
}

function int(env: Env, name: string, fallback: number, min: number, max: number): number {
  const v = str(env, name);
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  return n;
}

function address(env: Env, name: string): Hex | undefined {
  const v = str(env, name);
  if (v === undefined) return undefined;
  if (!isAddress(v)) throw new Error(`${name} must be a 0x address`);
  return v;
}

export function loadConfig(env: Env = process.env): Config {
  const mode = str(env, "OVERWINTER_MODE") ?? "local";
  if (mode !== "local" && mode !== "testnet") throw new Error("OVERWINTER_MODE must be local or testnet");

  const pricesFile = str(env, "OVERWINTER_PRICES");
  const prices = pricesFile ? parsePriceList(readFileSync(pricesFile, "utf8")) : DEFAULT_PRICES;

  const upstreamTimeoutMs = int(env, "UPSTREAM_TIMEOUT_MS", 60_000, 1_000, 100_000);
  const config: Config = {
    mode,
    host: str(env, "HOST") ?? "127.0.0.1",
    port: int(env, "PORT", 4020, 0, 65_535),
    prices,
    upstreamTimeoutMs,
    maxBodyBytes: int(env, "MAX_BODY_BYTES", 256 * 1024, 1_024, 16 * 1024 * 1024),
    maxMessages: int(env, "MAX_MESSAGES", 64, 1, 1_024),
    rateLimitPerMinute: int(env, "RATE_LIMIT_PER_MINUTE", 120, 1, 1_000_000),
    maxConcurrentPaid: int(env, "MAX_CONCURRENT_PAID", 16, 1, 10_000),
    trustProxy: str(env, "TRUST_PROXY") === "1",
  };

  const baseUrl = str(env, "UPSTREAM_BASE_URL");
  if (baseUrl) {
    const field = str(env, "UPSTREAM_MAX_TOKENS_FIELD") ?? "max_tokens";
    if (field !== "max_tokens" && field !== "max_completion_tokens") {
      throw new Error("UPSTREAM_MAX_TOKENS_FIELD must be max_tokens or max_completion_tokens");
    }
    const apiKey = str(env, "UPSTREAM_API_KEY");
    config.upstream = { baseUrl, maxTokensField: field, ...(apiKey ? { apiKey } : {}) };
  }

  if (mode === "testnet") {
    const mnemonic = str(env, "GATEWAY_MNEMONIC");
    if (!mnemonic) throw new Error("testnet mode needs GATEWAY_MNEMONIC, the gateway account's phrase");
    const vault = address(env, "PERENNIAL_VAULT");
    const escrow = address(env, "ESCROW_ADDRESS");
    if (!vault && !escrow) throw new Error("testnet mode needs PERENNIAL_VAULT, ESCROW_ADDRESS, or both");
    config.testnet = {
      mnemonic,
      ...(vault ? { vault } : {}),
      ...(escrow ? { escrow } : {}),
      maxFeePerGas: BigInt(int(env, "MAX_FEE_GWEI", 250, 1, 100_000)) * GWEI,
      maxPriorityFeePerGas: BigInt(int(env, "PRIORITY_FEE_GWEI", 1, 0, 100_000)) * GWEI,
    };
  }
  return config;
}
