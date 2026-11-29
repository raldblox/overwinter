// The owner credits the agent's fUSD deposit in the escrow directly, from the owner's EVM account.
// The owner's account needs an EVM window scoped to fUSD and the escrow, and fUSD as an ERC-20.
//   OWNER_MNEMONIC="..." AGENT_ADDRESS="0x…" npx tsx deposit-for.ts 0.01
import { erc20Abi, pq402EscrowAbi, qorechainTestnet, viemChainOf } from "@pq402/scheme-qorechain";
import { createPublicClient, createWalletClient, http, parseUnits, type Hex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { requireEnv } from "./chain.js";

const FUSD = qorechainTestnet.defaultAsset.address;
const ESCROW = "0xb7384fe171670fba5af74fc8f5aa99ef084025cd";
const amount = parseUnits(process.argv[2] ?? "0.01", 6);
const agent = requireEnv("AGENT_ADDRESS") as Hex;

const chain = viemChainOf(qorechainTestnet);
const account = mnemonicToAccount(requireEnv("OWNER_MNEMONIC"));
const reader = createPublicClient({ chain, transport: http() });
const wallet = createWalletClient({ account, chain, transport: http() });
// Explicit fee caps: each transaction reserves gas x maxFeePerGas of the window's value.
const fees = { maxFeePerGas: 150_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n };

const approve = await wallet.writeContract({
  address: FUSD,
  abi: erc20Abi,
  functionName: "approve",
  args: [ESCROW, amount],
  gas: 80_000n,
  ...fees,
});
await reader.waitForTransactionReceipt({ hash: approve });
const deposit = await wallet.writeContract({
  address: ESCROW,
  abi: pq402EscrowAbi,
  functionName: "depositFor",
  args: [agent, amount],
  gas: 150_000n,
  ...fees,
});
await reader.waitForTransactionReceipt({ hash: deposit });
const balance = await reader.readContract({
  address: ESCROW,
  abi: pq402EscrowAbi,
  functionName: "balanceOf",
  args: [agent],
});
console.log(`approve ${approve}\ndeposit ${deposit}\nagent's deposit now ${Number(balance) / 1e6} fUSD`);
