/**
 * Testnet mode: real chain reads (PQC precompiles, KEM registry, Perennial
 * vault) and real settlement transactions, sent from the gateway account,
 * which pays their gas. The gateway's EVM window must be open, scoped to the
 * vault (and the escrow if one is used), before payments can settle.
 */
import { ML_DSA_87_ALGORITHM_ID, type Hex } from "@pq402/core";
import {
  EvmChainReader,
  EvmSettler,
  qorechainTestnet,
  viemChainOf,
  type ChainReader,
  type Settler,
} from "@pq402/scheme-qorechain";
import type { GatewayIdentity } from "@pq402/server";
import { createPublicClient, createWalletClient, http, type PublicClient } from "viem";
import { identityFromMnemonic } from "./identity.js";

export interface TestnetOptions {
  mnemonic: string;
  vault?: Hex;
  escrow?: Hex;
  /** Fee caps in wei. Each settlement reserves gas × maxFeePerGas of the gateway's EVM window. */
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}

export interface TestnetBackend {
  chain: ChainReader;
  settler: Settler;
  gateway: GatewayIdentity;
  qor: string;
  vault?: Hex;
  escrow?: Hex;
}

export async function testnetBackend(o: TestnetOptions): Promise<TestnetBackend> {
  const id = await identityFromMnemonic(o.mnemonic);
  const chain = viemChainOf(qorechainTestnet);
  const publicClient = createPublicClient({ chain, transport: http() }) as PublicClient;
  const walletClient = createWalletClient({ account: id.evm, chain, transport: http() });
  const reader = new EvmChainReader({ network: qorechainTestnet, publicClient });

  // Fail at start, not on the first paid call: agents check the receipt and
  // seal to these keys, so both must be on chain.
  const status = await reader.keyStatus(id.address);
  if (!status.registered || !status.possessionProven || status.algorithmId !== ML_DSA_87_ALGORITHM_ID) {
    throw new Error(`gateway ${id.address} has no ML-DSA-87 key with proven possession on chain`);
  }
  await reader.kemKey(id.address).catch(() => {
    throw new Error(`gateway ${id.address} has no ML-KEM-1024 key in the KEM registry`);
  });

  return {
    chain: reader,
    settler: new EvmSettler({
      publicClient,
      walletClient,
      maxFeePerGas: o.maxFeePerGas,
      maxPriorityFeePerGas: o.maxPriorityFeePerGas,
    }),
    gateway: { address: id.address, mldsaSecretKey: id.mldsa.secretKey, sealKeys: id.seal },
    qor: id.qor,
    ...(o.vault ? { vault: o.vault } : {}),
    ...(o.escrow ? { escrow: o.escrow } : {}),
  };
}
