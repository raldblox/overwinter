# @pq-apps/overwinter-agent

The paying side of Overwinter: an agent asks a model a question through the
official OpenAI SDK, and pays for each answer itself. Underneath, the SDK's
`fetch` answers the service's `402` with an ML-DSA-87 signed payment, seals the
prompt to the service's ML-KEM-1024 key, checks the service's signed receipt
and opens the sealed answer with the agent's own key.

```ts
import { createAgent, agentIdentity, chainKeys } from "@pq-apps/overwinter-agent";

const agent = createAgent({
  serviceUrl: "https://your-overwinter.example",
  identity: await agentIdentity(process.env.AGENT_MNEMONIC!), // the agent's own keys
  keys: chainKeys(),                                          // keys and balances from QoreChain
  maxPrice: 5_000n,                                           // never sign more than 0.005 fUSD a call
});
const answer = await agent.ask("What does one call cost?");
console.log(answer.text, answer.payment.settlement.transaction);
```

It also builds the agent's allowance: a key linked to its owner's account
with a spending rule the chain enforces (fUSD only, per execution and per day,
only crediting the agent's escrow balance, until an expiry): `linkMessages`,
`topUpMessage`.

Design, threat model and testnet runs: the
[repository](https://github.com/raldblox/overwinter). MIT licence.
