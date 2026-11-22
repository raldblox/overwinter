/**
 * The whole flow in one process, in local mode:
 *
 *   pnpm demo
 *
 * 1. start the service (in-memory chain, deterministic local model);
 * 2. an agent with its own ML-DSA-87 key registers it, a position is opened
 *    for it and it deposits fUSD in the escrow;
 * 3. an unpaid call gets 402 with the price;
 * 4. the agent pays from its Perennial position (pq-perennial);
 * 5. the agent pays from its fUSD (pq-erc20);
 * 6. the operator's view: what settled, from the service's metrics and the chain.
 *
 * Signatures and sealing are real; the chain and the money are in memory.
 * docs/quickstart.md shows the same flow on the QoreChain testnet.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { qorechainTestnet } from "@pq402/scheme-qorechain";
import { createAgent, type Answer } from "../agent/src/agent.js";
import { freshIdentity } from "../agent/src/identity.js";
import { localKeys } from "../agent/src/keys.js";
import { createService } from "../service/src/app.js";
import { localBackend } from "../service/src/local-chain.js";
import { DEFAULT_PRICES, formatFusd } from "../service/src/prices.js";
import { LocalModel } from "../service/src/providers/local.js";

const f = (atomic: bigint | string) => `${formatFusd(BigInt(atomic))} fUSD`;

function show(a: Answer) {
  const p = a.payment;
  console.log(`   answer (opened by the agent): ${a.text}`);
  console.log(
    `   paid ${f(p.requirements.amount)} with ${p.requirements.scheme}, transaction ${p.settlement.transaction}`,
  );
  console.log(`   prompt sealed: ${p.requestSealed}; receipt from ${p.receipt?.gateway} verified`);
}

async function main() {
  console.log("1. Start the service (local mode: in-memory chain, deterministic local model)");
  const backend = localBackend();
  const service = createService({
    network: qorechainTestnet,
    chain: backend.chain,
    settler: backend.settler,
    gateway: backend.gateway,
    vault: backend.vault,
    escrow: backend.escrow,
    prices: DEFAULT_PRICES,
    providers: [new LocalModel()],
    extraRoutes: backend.routes,
  });
  const server = createServer(service.listener);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  console.log(`   ${url}, service account ${backend.gateway.address}`);

  try {
    console.log("2. An agent with its own ML-DSA-87 key");
    const identity = await freshIdentity();
    const keys = localKeys(url);
    await keys.register(identity);
    const positionId = await keys.openPosition(identity.address, 10_000n);
    const escrow = await keys.depositEscrow(identity.address, 10_000n);
    console.log(`   agent ${identity.address}: keys registered with proof of possession`);
    console.log(
      `   Perennial position ${positionId} opened for it with ${f(10_000n)}; ${f(escrow)} in its escrow`,
    );

    console.log("3. A call without payment");
    const res = await fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: { "PQ402-Probe": "1" },
    });
    const required = decodePaymentRequiredHeader(res.headers.get("PAYMENT-REQUIRED")!);
    console.log(
      `   ${res.status} Payment Required: ${required.accepts.map((a) => `${a.scheme} ${f(a.amount)}`).join(", ")}`,
    );
    const sealing = required.extensions?.["pq402-sealing"] as { info?: { gateway?: string } } | undefined;
    console.log(`   answers sealed; prompts sealed to ${sealing?.info?.gateway}`);

    const common = { serviceUrl: url, identity, keys, maxPrice: 5_000n };
    console.log(`4. Pay from the Perennial position (pq-perennial)`);
    show(await createAgent({ ...common, positionId }).ask("What does one call cost?"));
    console.log(`5. Pay from fUSD in the escrow (pq-erc20)`);
    show(await createAgent(common).ask("And paid from fUSD?"));

    console.log("6. The operator's view");
    const m = service.metrics;
    console.log(
      `   settled: ${m.get("overwinter_payments_settled_total", { scheme: "pq-perennial" })} pq-perennial, ` +
        `${m.get("overwinter_payments_settled_total", { scheme: "pq-erc20" })} pq-erc20`,
    );
    console.log(
      `   service account received ${f(backend.memory.paidTo(backend.gateway.address))} on the (in-memory) chain`,
    );
    const pos = await keys.perennialPosition!(backend.vault, positionId);
    console.log(
      `   position ${positionId} can still spend ${f(pos.buffer)}; escrow holds ${f(await backend.chain.escrowBalance(backend.escrow, identity.address))}`,
    );
  } finally {
    server.close();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
