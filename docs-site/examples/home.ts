// An agent with its own keys pays a local Overwinter service for one answer.
// Start the service first: npx @pq-apps/overwinter
import { createAgent, freshIdentity, localKeys } from "@pq-apps/overwinter-agent";

const serviceUrl = process.env.OVERWINTER_URL ?? "http://127.0.0.1:4020";
const identity = await freshIdentity(); // the agent's own ML-DSA-87 and ML-KEM-1024 keys
const keys = localKeys(serviceUrl); // local mode: the service's in-memory chain
await keys.register(identity); // register both keys, with proof of possession
await keys.depositEscrow(identity.address, 10_000n); // 0.01 fUSD to pay from

const agent = createAgent({ serviceUrl, identity, keys, maxPrice: 5_000n });
const answer = await agent.ask("What does one call cost?");

console.log(answer.text);
console.log(
  `paid ${answer.payment.requirements.amount} (atomic fUSD) in ${answer.payment.settlement.transaction}`,
);
