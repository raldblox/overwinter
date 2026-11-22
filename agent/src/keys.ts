/**
 * Where the agent reads other accounts' keys and its position: the chain on
 * the testnet, the service's in-memory chain in local mode.
 */
import { mldsaSign, type Hex } from "@pq402/core";
import type { KeyDirectory } from "@pq402/client";
import { EvmChainReader, qorechainTestnet, type PerennialPosition } from "@pq402/scheme-qorechain";
import { keccak256 } from "viem";
import type { AgentIdentity } from "./identity.js";

/** The testnet: precompiles and vault over EVM JSON-RPC, KEM registry over REST. */
export function chainKeys(): KeyDirectory {
  return new EvmChainReader({ network: qorechainTestnet });
}

const unb64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(`${url}: ${body.error ?? res.status}`);
  return body;
}

/**
 * Local mode: the keys and positions of the service's in-memory chain. This
 * trusts the service for the gateway's keys, which the testnet never does;
 * it exists so the round trip runs without funds.
 */
export function localKeys(serviceUrl: string): KeyDirectory & {
  register(id: AgentIdentity): Promise<void>;
  openPosition(beneficiary: Hex, buffer: bigint): Promise<bigint>;
  depositEscrow(payer: Hex, amount: bigint): Promise<bigint>;
} {
  const base = `${serviceUrl.replace(/\/+$/, "")}/local-chain`;
  return {
    async keyStatus(account) {
      const k = await getJson<{
        registered: boolean;
        algorithmId: number;
        publicKey: string;
        possessionProven: boolean;
      }>(`${base}/keys/${account}`);
      return { ...k, publicKey: unb64(k.publicKey) };
    },
    async kemKey(account) {
      const k = await getJson<{ kemKey: string | null }>(`${base}/keys/${account}`);
      if (!k.kemKey) throw new Error(`no KEM key registered for ${account}`);
      return unb64(k.kemKey);
    },
    async perennialPosition(_vault, positionId): Promise<PerennialPosition> {
      const p = await getJson<Record<string, string | boolean>>(`${base}/positions/${positionId}`);
      return {
        beneficiary: p.beneficiary as Hex,
        nonce: BigInt(p.nonce as string),
        buffer: BigInt(p.buffer as string),
        pendingYield: BigInt(p.pendingYield as string),
        closed: p.closed as boolean,
        succeeded: p.succeeded as boolean,
        budgetMode: p.budgetMode as boolean,
        principal: BigInt(p.principal as string),
        budgetRemaining: BigInt(p.budgetRemaining as string),
      };
    },
    async register(id) {
      const message = new TextEncoder().encode(
        `overwinter local registration\n${id.address.toLowerCase()}\n${keccak256(id.seal.mlkemPublicKey)}`,
      );
      await getJson(`${base}/accounts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          address: id.address,
          mldsaPublicKey: b64(id.mldsa.publicKey),
          kemPublicKey: b64(id.seal.mlkemPublicKey),
          proof: b64(mldsaSign(id.mldsa.secretKey, message)),
        }),
      });
    },
    async openPosition(beneficiary, buffer) {
      const r = await getJson<{ positionId: string }>(`${base}/positions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ beneficiary, buffer: buffer.toString() }),
      });
      return BigInt(r.positionId);
    },
    async depositEscrow(payer, amount) {
      const r = await getJson<{ balance: string }>(`${base}/escrow`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ payer, amount: amount.toString() }),
      });
      return BigInt(r.balance);
    },
  };
}
