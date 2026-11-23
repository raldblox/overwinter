#!/usr/bin/env node
/**
 * The reference agent.
 *
 *   pnpm agent "question" ["another question" ...]
 *
 * Local mode (the service runs with OVERWINTER_MODE=local): a fresh key each
 * run, registered on the service's in-memory chain with proof of possession,
 * and a position holding 0.01 fUSD opened for it.
 *
 * Testnet mode (AGENT_MNEMONIC and AGENT_POSITION set): the agent's own
 * account, whose ML-DSA-87 and ML-KEM-1024 keys are registered on QoreChain
 * and which is the beneficiary of AGENT_POSITION in the vault the service
 * accepts. The agent needs no QOR: the service relays the payment.
 */
import type { Hex } from "@pq402/core";
import { createAgent } from "./agent.js";
import { agentIdentity, freshIdentity } from "./identity.js";
import { chainKeys, localKeys } from "./keys.js";

const fusd = (atomic: bigint | string) => {
  const a = BigInt(atomic);
  const frac = (a % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${a / 1_000_000n}${frac ? `.${frac}` : ""} fUSD`;
};

async function main() {
  const questions = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (questions.length === 0)
    questions.push("How many paid calls an hour does 500 fUSD at 0.002 a call last?");
  const serviceUrl = process.env.OVERWINTER_URL?.trim() || "http://127.0.0.1:4020";
  const maxPrice = BigInt(process.env.AGENT_MAX_PRICE?.trim() || "5000");
  const mnemonic = process.env.AGENT_MNEMONIC?.trim();
  const model = process.env.AGENT_MODEL?.trim();

  const info = await fetch(`${serviceUrl}/local-chain/info`).catch(() => undefined);
  const local = info?.ok === true;
  const identity = mnemonic ? await agentIdentity(mnemonic) : await freshIdentity();
  console.log(`agent ${identity.address} (${identity.qor})`);

  let keys;
  let positionId: bigint;
  let vault: Hex | undefined;
  if (local) {
    const lk = localKeys(serviceUrl);
    await lk.register(identity);
    positionId = await lk.openPosition(identity.address, 10_000n);
    vault = ((await info.json()) as { vault: Hex }).vault;
    console.log(
      `local chain: keys registered, position ${positionId} opened with ${fusd(10_000n)} for this agent`,
    );
    keys = lk;
  } else {
    const position = process.env.AGENT_POSITION?.trim();
    if (!mnemonic || !position)
      throw new Error("against a testnet service set AGENT_MNEMONIC and AGENT_POSITION");
    positionId = BigInt(position);
    keys = chainKeys();
  }

  const agent = createAgent({
    serviceUrl,
    identity,
    keys,
    positionId,
    maxPrice,
    ...(model ? { model } : {}),
  });
  for (const question of questions) {
    console.log(`\n> ${question}`);
    const a = await agent.ask(question);
    const p = a.payment;
    console.log(a.text);
    console.log(
      `paid ${fusd(p.requirements.amount)} to ${p.requirements.payTo} from position ${positionId} (${p.requirements.scheme})`,
    );
    console.log(
      `  transaction ${p.settlement.transaction}${local ? " (in-memory chain, not on QoreChain)" : ""}`,
    );
    console.log(
      `  prompt sealed: ${p.requestSealed}; receipt signed by ${p.receipt?.gateway}, verified against its registered key`,
    );
    if (a.usage) console.log(`  tokens: ${a.usage.prompt_tokens} in, ${a.usage.completion_tokens} out`);
    const vaultAddress = vault ?? (p.requirements.extra as { vault?: Hex } | undefined)?.vault;
    if (vaultAddress && keys.perennialPosition) {
      const pos = await keys.perennialPosition(vaultAddress, positionId);
      console.log(
        `  position ${positionId} can still spend ${fusd(pos.buffer + pos.pendingYield)} (next action nonce ${pos.nonce})`,
      );
    }
  }
}

main().catch((err: unknown) => {
  console.error(`agent: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
