// The owner links the agent's allowance key to the owner's account, with a spending rule the
// chain enforces on every execution. Run by the owner, with the owner's phrase.
//   OWNER_MNEMONIC="..." AGENT_MNEMONIC="..." npx tsx link-allowance.ts
import { allowanceKey, linkMessages, type AllowanceTerms } from "@pq-apps/overwinter-agent";
import { deriveUnifiedAccount } from "@qorechain/sdk";
import { broadcast, net, requireEnv } from "./chain.js";

const ESCROW = "0xb7384fe171670fba5af74fc8f5aa99ef084025cd"; // the PQ-402 escrow on the testnet

export const terms: AllowanceTerms = {
  escrow: ESCROW, // the only contract the key may call: escrow.depositFor(agent, amount)
  perExecution: 4_000n, // at most 0.004 fUSD per execution
  daily: 10_000n, // at most 0.01 fUSD per UTC day
};

const ownerMnemonic = requireEnv("OWNER_MNEMONIC");
const owner = await deriveUnifiedAccount(ownerMnemonic, 0);
// The agent's ed25519 allowance key, derived from the agent's own phrase.
const key = allowanceKey(requireEnv("AGENT_MNEMONIC"));

const { messages, expiryUnix, pubkey } = linkMessages({
  owner: owner.cosmos,
  chainId: net.chainId,
  agentPrivateKey: key.privateKey, // signs the possession proof; never leaves the agent in production
  terms,
  days: 7, // the link expires; the owner can also revoke it at once
});

console.log(
  `linking ed25519 ${Buffer.from(pubkey).toString("hex")} until ${new Date(expiryUnix * 1000).toISOString()}`,
);
console.log("linked:", await broadcast(ownerMnemonic, messages)); // MsgUpdateSpendingRules + MsgRegisterAuthenticator
