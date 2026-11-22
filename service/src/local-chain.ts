/**
 * Local mode: the service runs on PQ-402's in-memory model of the chain, with
 * real ML-DSA-87 and ML-KEM-1024 but no network, and exposes a few free
 * routes under `/local-chain/` that stand in for what an agent does on the
 * real chain: register its keys and have a Perennial position opened for it.
 *
 * Nothing here exists in testnet mode. The in-memory chain proves nothing
 * about QoreChain; it lets the whole paid round trip run without funds.
 */
import { generateSealKeys, mldsaKeyPair, mldsaVerify, type Hex } from "@pq402/core";
import { MemoryChain, type ChainReader, type Settler } from "@pq402/scheme-qorechain";
import type { GatewayIdentity, HandlerResult, PaidRequest } from "@pq402/server";
import { isAddress, keccak256, toHex } from "viem";

export const LOCAL_VAULT = "0x00000000000000000000000000000000000000f6" as Hex;
export const LOCAL_ESCROW = "0x00000000000000000000000000000000000000e5" as Hex;
/** The most a local position may be opened with: 1 fUSD, 500 calls at the default price. */
export const LOCAL_MAX_BUFFER = 1_000_000n;

/** What an agent signs with its ML-DSA-87 key to register on the local chain. */
export function registrationMessage(address: Hex, kemPublicKey: Uint8Array): Uint8Array {
  return new TextEncoder().encode(
    `overwinter local registration\n${address.toLowerCase()}\n${keccak256(kemPublicKey)}`,
  );
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const unb64 = (s: unknown) => (typeof s === "string" ? new Uint8Array(Buffer.from(s, "base64")) : undefined);
const json = (status: number, value: unknown): HandlerResult => ({
  status,
  contentType: "application/json",
  body: new TextEncoder().encode(
    JSON.stringify(value, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v)),
  ),
});

/**
 * PQ-402's in-memory chain keeps the time it was created at. Payments carry
 * times from the payer's clock (a pq-erc20 payment is valid from 30 s before
 * it), so on a service that has run longer than that every fUSD payment
 * would be "not yet valid". This one moves its clock forward to wall time
 * whenever the time is read, as a real chain's blocks do.
 */
class WallClockChain extends MemoryChain {
  override async now(): Promise<number> {
    const chainTime = await super.now();
    const wallTime = Math.floor(Date.now() / 1000);
    if (wallTime > chainTime) this.advance(wallTime - chainTime);
    return super.now();
  }
}

export interface LocalBackend {
  chain: ChainReader;
  memory: MemoryChain;
  settler: Settler;
  gateway: GatewayIdentity;
  vault: Hex;
  escrow: Hex;
  routes: (req: PaidRequest) => Promise<HandlerResult | undefined>;
}

/** A fresh in-memory chain with a gateway whose keys are random and registered. */
export function localBackend(): LocalBackend {
  const memory = new WallClockChain(LOCAL_ESCROW);
  const address = toHex(crypto.getRandomValues(new Uint8Array(20)));
  const mldsa = mldsaKeyPair();
  const seal = generateSealKeys();
  memory.registerKey(address, mldsa.publicKey);
  memory.registerKemKey(address, seal.mlkemPublicKey);
  let nextPosition = 1n;

  async function routes(req: PaidRequest): Promise<HandlerResult | undefined> {
    const path = req.target.split("?")[0] ?? "";
    if (!path.startsWith("/local-chain/")) return undefined;
    const method = req.method.toUpperCase();
    const parts = path.split("/").slice(2);

    if (method === "GET" && parts[0] === "info") {
      return json(200, { mode: "local", gateway: address, vault: LOCAL_VAULT, escrow: LOCAL_ESCROW });
    }
    if (method === "GET" && parts[0] === "keys" && parts[1] && isAddress(parts[1])) {
      const status = await memory.keyStatus(parts[1]);
      const kem = await memory.kemKey(parts[1]).catch(() => undefined);
      return json(200, {
        registered: status.registered,
        algorithmId: status.algorithmId,
        possessionProven: status.possessionProven,
        publicKey: b64(status.publicKey),
        kemKey: kem ? b64(kem) : null,
      });
    }
    if (method === "GET" && parts[0] === "positions" && parts[1] && /^[0-9]+$/.test(parts[1])) {
      try {
        return json(200, await memory.perennialPosition(LOCAL_VAULT, BigInt(parts[1])));
      } catch {
        return json(404, { error: "unknown position" });
      }
    }
    if (method === "GET" && parts[0] === "received" && parts[1] && isAddress(parts[1])) {
      return json(200, { received: memory.paidTo(parts[1]) });
    }

    let body: Record<string, unknown>;
    try {
      body = JSON.parse(new TextDecoder().decode(req.body)) as Record<string, unknown>;
    } catch {
      return json(400, { error: "the body must be JSON" });
    }
    if (method === "POST" && parts[0] === "accounts") {
      // Registration with proof of possession: the agent signs with the key it registers.
      const account = body.address;
      const publicKey = unb64(body.mldsaPublicKey);
      const kemKey = unb64(body.kemPublicKey);
      const proof = unb64(body.proof);
      if (typeof account !== "string" || !isAddress(account) || !publicKey || !kemKey || !proof) {
        return json(400, { error: "address, mldsaPublicKey, kemPublicKey and proof are required" });
      }
      if (!mldsaVerify(publicKey, registrationMessage(account, kemKey), proof)) {
        return json(400, { error: "the proof does not verify with that ML-DSA-87 key" });
      }
      memory.registerKey(account, publicKey);
      memory.registerKemKey(account, kemKey);
      return json(200, { registered: account, mldsaKey: keccak256(publicKey), kemKey: keccak256(kemKey) });
    }
    if (method === "POST" && parts[0] === "positions") {
      // Stands in for an owner opening a Perennial position with the agent as beneficiary.
      const beneficiary = body.beneficiary;
      const buffer =
        typeof body.buffer === "string" && /^[0-9]+$/.test(body.buffer) ? BigInt(body.buffer) : -1n;
      if (
        typeof beneficiary !== "string" ||
        !isAddress(beneficiary) ||
        buffer <= 0n ||
        buffer > LOCAL_MAX_BUFFER
      ) {
        return json(400, {
          error: `beneficiary and a buffer of 1 to ${LOCAL_MAX_BUFFER} atomic fUSD are required`,
        });
      }
      if (!(await memory.keyStatus(beneficiary)).registered) {
        return json(400, { error: "register the beneficiary's keys first" });
      }
      const positionId = nextPosition++;
      memory.openPosition(LOCAL_VAULT, positionId, beneficiary, buffer);
      return json(200, { vault: LOCAL_VAULT, positionId });
    }
    if (method === "POST" && parts[0] === "escrow") {
      // Stands in for the payer's own fUSD deposit into PQ402Escrow (pq-erc20).
      const payer = body.payer;
      const amount =
        typeof body.amount === "string" && /^[0-9]+$/.test(body.amount) ? BigInt(body.amount) : -1n;
      if (typeof payer !== "string" || !isAddress(payer) || amount <= 0n || amount > LOCAL_MAX_BUFFER) {
        return json(400, {
          error: `payer and an amount of 1 to ${LOCAL_MAX_BUFFER} atomic fUSD are required`,
        });
      }
      memory.deposit(payer, amount);
      return json(200, { escrow: LOCAL_ESCROW, balance: await memory.escrowBalance(LOCAL_ESCROW, payer) });
    }
    return json(404, { error: "no such local-chain route" });
  }

  return {
    chain: memory,
    memory,
    settler: memory.settler(address),
    gateway: { address, mldsaSecretKey: mldsa.secretKey, sealKeys: seal },
    vault: LOCAL_VAULT,
    escrow: LOCAL_ESCROW,
    routes,
  };
}
