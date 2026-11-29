// The owner links the agent's allowance key to the owner's account, with a spending rule the
// chain enforces on every execution. Run by the owner, with the owner's phrase.
//   OWNER_MNEMONIC="..." AGENT_MNEMONIC="..." npx tsx link-allowance.ts
import { allowanceKey, linkMessages } from "@pq-apps/overwinter-agent";
import { deriveUnifiedAccount } from "@qorechain/sdk";
import { terms } from "./allowance-terms.js";
import { broadcast, net, requireEnv } from "./chain.js";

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
