// An agent with its own registered keys pays a testnet Overwinter service from its fUSD
// deposit in the escrow, reading every key and balance from QoreChain.
//   AGENT_MNEMONIC="..." OVERWINTER_URL="http://127.0.0.1:4020" npx tsx pay-testnet.ts
import { agentIdentity, chainKeys, createAgent } from "@pq-apps/overwinter-agent";
import { requireEnv } from "./chain.js";

const agent = createAgent({
  serviceUrl: process.env.OVERWINTER_URL ?? "http://127.0.0.1:4020",
  identity: await agentIdentity(requireEnv("AGENT_MNEMONIC")),
  keys: chainKeys(), // the service's keys from the chain's registries, never from the service
  maxPrice: 5_000n,
});

const answer = await agent.ask("What does one call cost?");
const p = answer.payment;
console.log(answer.text);
console.log(`paid ${Number(p.requirements.amount) / 1e6} fUSD with ${p.requirements.scheme}`);
console.log(`transaction ${p.settlement.transaction}`);
console.log(`receipt from ${p.receipt?.gateway}, verified against its on-chain key`);
