// Open (or close) the service account's EVM window: the service relays each settlement as an
// EVM transaction, and an account can send EVM transactions only inside an open window.
// Scope it to the contracts the service settles through, and bound it in blocks, count and value.
//   GATEWAY_MNEMONIC="..." npx tsx open-window.ts          (open)
//   GATEWAY_MNEMONIC="..." npx tsx open-window.ts close    (close)
import { evmWindowCost } from "@qorechain/evm";
import { closeEvmWindowMsg, deriveUnifiedAccount, openEvmWindowMsg } from "@qorechain/sdk";
import { broadcast, requireEnv } from "./chain.js";

const ESCROW = "0xb7384fe171670fba5af74fc8f5aa99ef084025cd"; // PQ-402 escrow, settles fUSD deposits
const mnemonic = requireEnv("GATEWAY_MNEMONIC");
const account = await deriveUnifiedAccount(mnemonic, 0);

if (process.argv[2] === "close") {
  console.log("window closed:", await broadcast(mnemonic, [closeEvmWindowMsg(account.cosmos)]));
} else {
  const maxTxs = 10n; // ten settlements
  // Each transaction reserves gas limit x fee cap of the window's value: size it to the service's cap.
  const maxValue = evmWindowCost({ gas: 350_000n, maxFeePerGas: 250_000_000_000n }) * maxTxs;
  const open = openEvmWindowMsg({
    sender: account.cosmos,
    blocks: 3_000n, // about an hour at 1.4 s a block
    maxTxs,
    maxValue,
    allowedTargets: [ESCROW], // the only contract the window may call
  });
  console.log("window opened:", await broadcast(mnemonic, [open]));
}
