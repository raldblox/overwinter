// The operator's view of one paid call: read the settlement event back from the chain.
//   npx tsx observe-settlement.ts 0xda2abaac93ddbcee941c289b58d7dcf19c54f5b49169919bcac838ca59c639f4
import { perennialVaultAbi, pq402EscrowAbi, qorechainTestnet, viemChainOf } from "@pq402/scheme-qorechain";
import { createPublicClient, decodeEventLog, formatUnits, http, type Hex } from "viem";

const tx = (process.argv[2] ?? "0xda2abaac93ddbcee941c289b58d7dcf19c54f5b49169919bcac838ca59c639f4") as Hex;
const client = createPublicClient({ chain: viemChainOf(qorechainTestnet), transport: http() });
const receipt = await client.getTransactionReceipt({ hash: tx });

for (const log of receipt.logs) {
  try {
    const event = decodeEventLog({ abi: pq402EscrowAbi, data: log.data, topics: log.topics });
    if (event.eventName === "Settled") {
      const { payer, payTo, amount, requestHash } = event.args;
      console.log(
        `Settled: ${payer} paid ${payTo} ${formatUnits(amount, 6)} fUSD for request ${requestHash}`,
      );
    }
  } catch {
    // not an escrow event
  }
  try {
    const event = decodeEventLog({ abi: perennialVaultAbi, data: log.data, topics: log.topics });
    if (event.eventName === "Spent") {
      const { positionId, to, amount, ref } = event.args;
      console.log(
        `Spent: position ${positionId} paid ${to} ${formatUnits(amount, 6)} fUSD for request ${ref}`,
      );
    }
  } catch {
    // not a vault event
  }
}
console.log(`block ${receipt.blockNumber}, gas ${receipt.gasUsed}, status ${receipt.status}`);
