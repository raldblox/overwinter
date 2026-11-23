#!/usr/bin/env node
/**
 * Starts the service.
 *
 *   OVERWINTER_MODE=local    (default) in-memory chain, no funds needed
 *   OVERWINTER_MODE=testnet  QoreChain testnet, gateway key from GATEWAY_MNEMONIC
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { qorechainTestnet } from "@pq402/scheme-qorechain";
import { createService, PAYMENT_TIMEOUT_SECONDS } from "./app.js";
import { loadConfig } from "./config.js";
import { localBackend } from "./local-chain.js";
import { jsonLogger } from "./observe.js";
import { formatFusd, quote } from "./prices.js";
import { LocalModel } from "./providers/local.js";
import { OpenAICompatibleProvider } from "./providers/openai.js";
import type { Provider } from "./providers/provider.js";
import { testnetBackend } from "./testnet.js";

const log = jsonLogger();

async function main() {
  const config = loadConfig();
  if (config.upstreamTimeoutMs >= PAYMENT_TIMEOUT_SECONDS * 1000) {
    throw new Error("UPSTREAM_TIMEOUT_MS must be shorter than a payment's validity");
  }
  const providers: Provider[] = [new LocalModel()];
  if (config.upstream) {
    providers.push(
      new OpenAICompatibleProvider({
        baseUrl: config.upstream.baseUrl,
        maxTokensField: config.upstream.maxTokensField,
        ...(config.upstream.apiKey ? { apiKey: config.upstream.apiKey } : {}),
      }),
    );
  }

  const backend = config.mode === "local" ? localBackend() : await testnetBackend(config.testnet!);
  const service = createService({
    network: qorechainTestnet,
    chain: backend.chain,
    settler: backend.settler,
    gateway: backend.gateway,
    ...(backend.vault ? { vault: backend.vault } : {}),
    ...(backend.escrow ? { escrow: backend.escrow } : {}),
    prices: config.prices,
    providers,
    maxBodyBytes: config.maxBodyBytes,
    maxMessages: config.maxMessages,
    upstreamTimeoutMs: config.upstreamTimeoutMs,
    rateLimitPerMinute: config.rateLimitPerMinute,
    maxConcurrentPaid: config.maxConcurrentPaid,
    trustProxy: config.trustProxy,
    logger: log,
    ...("routes" in backend ? { extraRoutes: backend.routes } : {}),
  });

  // PQ-402 payment headers are about 9.4 KB; Node's default 16 KiB header limit holds them.
  const server = createServer(service.listener);
  await new Promise<void>((resolve) => server.listen(config.port, config.host, resolve));
  const { port } = server.address() as AddressInfo;

  const sold = config.prices.models.filter((m) => providers.some((p) => p.id === m.provider));
  log("info", "overwinter listening", {
    url: `http://${config.host}:${port}`,
    mode: config.mode,
    network: qorechainTestnet.network,
    gateway: backend.gateway.address,
    vault: backend.vault,
    escrow: backend.escrow,
    upstream: config.upstream ? new URL(config.upstream.baseUrl).host : undefined,
    models: sold.map((m) => `${m.id}=${formatFusd(quote(m).amount)} fUSD`).join(" "),
  });

  const stop = (signal: string) => {
    log("info", "overwinter stopping", { signal });
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
}

main().catch((err: unknown) => {
  log("error", "overwinter failed to start", { reason: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
