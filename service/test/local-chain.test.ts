import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateSealKeys, mldsaKeyPair, mldsaSign } from "@pq402/core";
import { qorechainTestnet } from "@pq402/scheme-qorechain";
import { createService } from "../src/app.js";
import { localBackend, registrationMessage } from "../src/local-chain.js";
import { createPq402Fetch } from "@pq402/client";
import { DEFAULT_PRICES } from "../src/prices.js";
import { LocalModel } from "../src/providers/local.js";

let server: Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

async function start() {
  const backend = localBackend();
  const service = createService({
    network: qorechainTestnet,
    chain: backend.chain,
    settler: backend.settler,
    gateway: backend.gateway,
    vault: backend.vault,
    escrow: backend.escrow,
    prices: DEFAULT_PRICES,
    providers: [new LocalModel()],
    extraRoutes: backend.routes,
  });
  server = createServer(service.listener);
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { backend, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

describe("local chain routes", () => {
  it("register an agent's keys only with proof of possession, then open a position for it", async () => {
    const { backend, origin } = await start();
    const address = "0x00000000000000000000000000000000000000c3";
    const mldsa = mldsaKeyPair();
    const seal = generateSealKeys();
    const proof = mldsaSign(mldsa.secretKey, registrationMessage(address, seal.mlkemPublicKey));

    const forged = await post(`${origin}/local-chain/accounts`, {
      address,
      mldsaPublicKey: b64(mldsa.publicKey),
      kemPublicKey: b64(seal.mlkemPublicKey),
      proof: b64(mldsaSign(mldsaKeyPair().secretKey, registrationMessage(address, seal.mlkemPublicKey))),
    });
    expect(forged.status).toBe(400);
    expect(
      (await post(`${origin}/local-chain/positions`, { beneficiary: address, buffer: "10000" })).status,
    ).toBe(400);

    const ok = await post(`${origin}/local-chain/accounts`, {
      address,
      mldsaPublicKey: b64(mldsa.publicKey),
      kemPublicKey: b64(seal.mlkemPublicKey),
      proof: b64(proof),
    });
    expect(ok.status).toBe(200);
    expect((await backend.chain.keyStatus(address)).possessionProven).toBe(true);

    const opened = await post(`${origin}/local-chain/positions`, { beneficiary: address, buffer: "10000" });
    expect(await opened.json()).toEqual({ vault: backend.vault, positionId: "1" });
    const pos = (await (await fetch(`${origin}/local-chain/positions/1`)).json()) as Record<string, unknown>;
    expect(pos).toMatchObject({ beneficiary: address, buffer: "10000", nonce: "0" });

    const keys = (await (await fetch(`${origin}/local-chain/keys/${backend.gateway.address}`)).json()) as {
      kemKey: string;
    };
    expect(keys.kemKey).toBe(b64(backend.gateway.sealKeys.mlkemPublicKey));
  });

  it("refuse oversized positions and unknown routes", async () => {
    const { origin } = await start();
    expect(
      (
        await post(`${origin}/local-chain/positions`, {
          beneficiary: "0x" + "1".repeat(40),
          buffer: "1000001",
        })
      ).status,
    ).toBe(400);
    expect((await fetch(`${origin}/local-chain/positions/9`)).status).toBe(404);
    expect((await post(`${origin}/local-chain/nothing`, {})).status).toBe(404);
  });

  it("keeps the in-memory chain's clock on wall time, so fUSD payments work after 30 s", async () => {
    const { backend, origin } = await start();
    const address = "0x00000000000000000000000000000000000000d4";
    const mldsa = mldsaKeyPair();
    const seal = generateSealKeys();
    await post(`${origin}/local-chain/accounts`, {
      address,
      mldsaPublicKey: b64(mldsa.publicKey),
      kemPublicKey: b64(seal.mlkemPublicKey),
      proof: b64(mldsaSign(mldsa.secretKey, registrationMessage(address, seal.mlkemPublicKey))),
    });
    await post(`${origin}/local-chain/escrow`, { payer: address, amount: "10000" });
    // A pq-erc20 payment is valid from 30 s before the payer's clock; the service has been up for 2 minutes.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 120_000 });
    try {
      const pay = createPq402Fetch({
        payer: address,
        mldsaSecretKey: mldsa.secretKey,
        sealKeys: seal,
        keys: backend.chain,
        chainId: qorechainTestnet.chainId,
        maxAmount: 5_000n,
      });
      const res = await pay(`${origin}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "two minutes later" }] }),
      });
      expect(res.status).toBe(200);
      expect(res.payment?.requirements.scheme).toBe("pq-erc20");
    } finally {
      vi.useRealTimers();
    }
  });
});
