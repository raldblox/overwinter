import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { generateSealKeys, mldsaKeyPair, type Hex } from "@pq402/core";
import { MemoryChain, qorechainTestnet } from "@pq402/scheme-qorechain";
import { createPq402Fetch } from "@pq402/client";
import { createService, type ServiceOptions } from "../src/app.js";
import { DEFAULT_PRICES } from "../src/prices.js";
import { LocalModel } from "../src/providers/local.js";

export const VAULT = "0x00000000000000000000000000000000000000f6" as Hex;
export const ESCROW = "0x00000000000000000000000000000000000000e5" as Hex;

export function party(address: Hex) {
  return { address, mldsa: mldsaKeyPair(), seal: generateSealKeys() };
}

/** A service on the in-memory chain with one agent holding a funded position and escrow deposit. */
export async function harness(over: Partial<ServiceOptions> = {}) {
  const chain = new MemoryChain(ESCROW);
  const gateway = party("0x00000000000000000000000000000000000000a1");
  const agent = party("0x00000000000000000000000000000000000000b2");
  for (const p of [gateway, agent]) {
    chain.registerKey(p.address, p.mldsa.publicKey);
    chain.registerKemKey(p.address, p.seal.mlkemPublicKey);
  }
  chain.openPosition(VAULT, 1n, agent.address, 10_000n); // five calls at 0.002 fUSD
  chain.deposit(agent.address, 1_000_000n);

  const service = createService({
    network: qorechainTestnet,
    chain,
    settler: chain.settler(gateway.address),
    gateway: { address: gateway.address, mldsaSecretKey: gateway.mldsa.secretKey, sealKeys: gateway.seal },
    vault: VAULT,
    escrow: ESCROW,
    prices: DEFAULT_PRICES,
    providers: [new LocalModel()],
    ...over,
  });
  const server: Server = createServer(service.listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const pay = (
    opts: { positionId?: bigint; maxAmount?: bigint; fetch?: typeof fetch } = {},
  ): ReturnType<typeof createPq402Fetch> =>
    createPq402Fetch({
      payer: agent.address,
      mldsaSecretKey: agent.mldsa.secretKey,
      sealKeys: agent.seal,
      keys: chain,
      chainId: qorechainTestnet.chainId,
      maxAmount: opts.maxAmount ?? 10_000n,
      ...(opts.positionId !== undefined ? { perennial: { positionId: opts.positionId } } : {}),
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    });

  return {
    chain,
    gateway,
    agent,
    service,
    origin,
    pay,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export const ask = (content: string, extra: Record<string, unknown> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ messages: [{ role: "user", content }], ...extra }),
});
