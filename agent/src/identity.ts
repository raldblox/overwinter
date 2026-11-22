import type { Hex, MlDsaKeyPair, SealKeyPair } from "@pq402/core";
import { deriveSealKeys } from "@qorechain/qoreseal";
import { deriveUnifiedAccount } from "@qorechain/sdk";
import { english, generateMnemonic, mnemonicToAccount } from "viem/accounts";

/** The agent's own account: one BIP-39 phrase gives its address, ML-DSA-87 key and ML-KEM-1024 keys. */
export interface AgentIdentity {
  address: Hex;
  qor: string;
  mldsa: MlDsaKeyPair;
  seal: SealKeyPair;
}

/** The same derivation the QoreChain SDK uses, so the keys match those registered on chain. */
export async function agentIdentity(mnemonic: string): Promise<AgentIdentity> {
  const unified = await deriveUnifiedAccount(mnemonic, 0);
  const evm = mnemonicToAccount(mnemonic);
  if (evm.address.toLowerCase() !== unified.evm.toLowerCase()) {
    throw new Error("the EVM account and the QoreChain unified account disagree");
  }
  return {
    address: evm.address,
    qor: unified.cosmos,
    mldsa: { publicKey: unified.pqc.publicKey, secretKey: unified.pqc.secretKey },
    seal: deriveSealKeys({ mnemonic }),
  };
}

/** A fresh, random identity held only in memory: local mode, nothing to lose. */
export function freshIdentity(): Promise<AgentIdentity> {
  return agentIdentity(generateMnemonic(english));
}
