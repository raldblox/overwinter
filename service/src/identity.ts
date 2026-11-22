import type { Hex, MlDsaKeyPair, SealKeyPair } from "@pq402/core";
import { deriveSealKeys } from "@qorechain/qoreseal";
import { deriveUnifiedAccount } from "@qorechain/sdk";
import { mnemonicToAccount, type HDAccount } from "viem/accounts";

/** A QoreChain account with the keys PQ-402 uses, all derived from one BIP-39 phrase. */
export interface Identity {
  /** EVM form (`0x…`) of the account. */
  address: Hex;
  /** Native form (`qor1…`) of the same 20 bytes. */
  qor: string;
  mldsa: MlDsaKeyPair;
  seal: SealKeyPair;
  /** Signs EVM transactions (settlements). */
  evm: HDAccount;
}

/**
 * Derive the account the QoreChain SDK derives: EVM key at m/44'/60'/0'/0/0,
 * its ML-DSA-87 key, and the QoreSeal ML-KEM-1024 keys. These are the keys
 * registered on chain for the account.
 */
export async function identityFromMnemonic(mnemonic: string): Promise<Identity> {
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
    evm,
  };
}
