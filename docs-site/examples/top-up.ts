// The agent tops up its own escrow deposit from the owner's account with its allowance key.
// A relayer (here the owner's account) broadcasts and pays the fee; the chain checks the rule.
//   OWNER_MNEMONIC="..." AGENT_MNEMONIC="..." npx tsx top-up.ts 0.004
//   ... npx tsx top-up.ts 0.006 beyond     (above the rule: the chain refuses it)
import { agentIdentity, allowanceKey, topUpMessage } from "@pq-apps/overwinter-agent";
import { deriveUnifiedAccount, fetchAuthNonce, resolveEvmAuthDigestVersion } from "@qorechain/sdk";
import { parseUnits } from "viem";
import { REST, broadcast, net, requireEnv } from "./chain.js";
import { terms } from "./allowance-terms.js";

const amount = parseUnits(process.argv[2] ?? "0.004", 6);
const ownerMnemonic = requireEnv("OWNER_MNEMONIC");
const owner = await deriveUnifiedAccount(ownerMnemonic, 0);
const agent = await agentIdentity(requireEnv("AGENT_MNEMONIC"));
const key = allowanceKey(requireEnv("AGENT_MNEMONIC"));

// The linked key's own counter, not the account's EVM nonce.
const { nonce } = await fetchAuthNonce({ rest: REST, address: owner.cosmos, pubkey: key.publicKey });

const message = await topUpMessage({
  relayer: owner.cosmos,
  chainId: net.chainId,
  owner: owner.cosmos,
  agentPrivateKey: key.privateKey,
  payer: agent.address, // credit the agent's own escrow deposit
  amount,
  terms,
  nonce,
  digestVersion: await resolveEvmAuthDigestVersion({ rest: REST }),
  beyondRule: process.argv[3] === "beyond", // skip the local check, to see the chain refuse it
});
const hash = await broadcast(ownerMnemonic, [message]);

// A refused execution is still in a block (code 0); the chain reports it with an event.
const tx = (await (await fetch(`${REST}/cosmos/tx/v1beta1/txs/${hash}`)).json()) as {
  tx_response?: { events?: { type: string; attributes: { key: string; value: string }[] }[] };
};
const failed = tx.tx_response?.events?.find((e) => e.type === "abstractaccount_execution_failed");
console.log(
  hash,
  failed ? `refused: ${failed.attributes.find((a) => a.key === "reason")?.value}` : "executed",
);
