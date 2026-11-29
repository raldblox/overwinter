// The agent's allowance: shared by the owner's link-allowance.ts and the agent's top-up.ts.
// This file only declares the limits; importing it sends nothing.
import type { AllowanceTerms } from "@pq-apps/overwinter-agent";

export const ESCROW = "0xb7384fe171670fba5af74fc8f5aa99ef084025cd"; // the PQ-402 escrow on the testnet

export const terms: AllowanceTerms = {
  escrow: ESCROW, // the only contract the key may call: escrow.depositFor(agent, amount)
  perExecution: 4_000n, // at most 0.004 fUSD per execution
  daily: 10_000n, // at most 0.01 fUSD per UTC day
};
