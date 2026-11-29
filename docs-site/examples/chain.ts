// Shared by the testnet samples: broadcast QoreChain native messages from an account's phrase.
import { StargateClient } from "@cosmjs/stargate";
import { EthNativeSigner, deriveUnifiedAccount, getNetwork } from "@qorechain/sdk";

export const net = getNetwork("testnet");
export const REST = net.endpoints.rest;

type Messages = Parameters<EthNativeSigner["sign"]>[0]["messages"];

/**
 * Sign with the account's keys and broadcast. "hybrid" signs with the classical key and
 * the account's registered ML-DSA-87 key; "classical" is needed only to register that key.
 */
export async function broadcast(
  mnemonic: string,
  messages: Messages,
  mode: "hybrid" | "classical" = "hybrid",
): Promise<string> {
  const account = await deriveUnifiedAccount(mnemonic, 0);
  const res = await fetch(`${REST}/cosmos/auth/v1beta1/accounts/${account.cosmos}`);
  if (!res.ok) throw new Error(`${account.cosmos} does not exist yet: send it some QOR first`);
  const body = (await res.json()) as { account?: Record<string, unknown> };
  const base = (body.account?.base_account ?? body.account ?? {}) as Record<string, string>;
  const signer = new EthNativeSigner(account, { signMode: mode, rest: REST });
  const transport = await StargateClient.connect(net.endpoints.rpc);
  try {
    const out = await signer.signAndBroadcast(transport, {
      chainId: net.chainId,
      accountNumber: BigInt(base.account_number ?? "0"),
      sequence: BigInt(base.sequence ?? "0"),
      fee: { amount: [{ denom: "uqor", amount: "100000" }], gas: "800000" },
      messages,
    });
    if (out.code !== 0)
      throw new Error(`transaction ${out.transactionHash} failed: ${out.rawLog ?? out.code}`);
    return out.transactionHash;
  } finally {
    transport.disconnect();
  }
}

export function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`set ${name}`);
  return value;
}
