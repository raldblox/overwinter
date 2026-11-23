/**
 * End to end, in local mode: the service on the in-memory chain with the
 * deterministic local model, and the reference agent paying it from a
 * Perennial position through the OpenAI SDK. Real ML-DSA-87 signatures, real
 * ML-KEM-1024 sealing, real HTTP; only the chain is in memory.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { qorechainTestnet } from "@pq402/scheme-qorechain";
import { createService, DEFAULT_PRICES, LocalModel, localBackend } from "../service/src/index.js";
import { createAgent, createPayingFetch } from "../agent/src/agent.js";
import OpenAI from "openai";
import { freshIdentity } from "../agent/src/identity.js";
import { localKeys } from "../agent/src/keys.js";

let server: Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

async function startService() {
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
  return { backend, service, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function fundedAgent(url: string, buffer = 10_000n, fetchImpl?: typeof fetch) {
  const identity = await freshIdentity();
  const keys = localKeys(url);
  await keys.register(identity);
  const positionId = await keys.openPosition(identity.address, buffer);
  const agent = createAgent({
    serviceUrl: url,
    identity,
    keys,
    positionId,
    maxPrice: 5_000n,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
  return { identity, keys, positionId, agent };
}

describe("the agent pays the service end to end", () => {
  it("asks, pays 0.002 fUSD per call from its position, and reads the sealed answers", async () => {
    const { backend, url } = await startService();
    const { agent, keys, positionId, identity } = await fundedAgent(url);

    const first = await agent.ask("What does one call cost?");
    expect(first.text).toContain("What does one call cost?");
    expect(first.payment.requirements).toMatchObject({ scheme: "pq-perennial", amount: "2000" });
    expect(first.payment.requestSealed).toBe(true);
    expect(first.payment.receipt?.gateway.toLowerCase()).toBe(backend.gateway.address.toLowerCase());
    expect(first.payment.settlement.transaction).toMatch(/^0x[0-9a-f]{64}$/);

    const second = await agent.ask("And another?");
    expect(second.payment.settlement.transaction).not.toBe(first.payment.settlement.transaction);

    const pos = await keys.perennialPosition!(backend.vault, positionId);
    expect(pos).toMatchObject({ beneficiary: identity.address, buffer: 6_000n, nonce: 2n });
    expect(backend.memory.paidTo(backend.gateway.address)).toBe(4_000n);
  });

  it("stops when the position is empty, without paying", async () => {
    const { backend, url } = await startService();
    const { agent } = await fundedAgent(url, 2_000n);
    await agent.ask("the only call this position can pay for");
    await expect(agent.ask("one too many")).rejects.toThrow(/insufficient_funds|payment not made/);
    expect(backend.memory.paidTo(backend.gateway.address)).toBe(2_000n);
  });

  it("refuses a service that charges more than the agent's limit", async () => {
    const { url } = await startService();
    const identity = await freshIdentity();
    const keys = localKeys(url);
    await keys.register(identity);
    const positionId = await keys.openPosition(identity.address, 10_000n);
    const agent = createAgent({ serviceUrl: url, identity, keys, positionId, maxPrice: 1_999n });
    await expect(agent.ask("hi")).rejects.toThrow(/exceeds the limit/);
  });

  it("recovers a paid answer whose connection dropped, paying once", async () => {
    const { backend, service, url } = await startService();
    let dropped = false;
    // The paid response is received by the network layer, then lost before the agent sees it.
    const flaky: typeof fetch = async (input, init) => {
      const res = await fetch(input, init);
      if (!dropped && new Headers(init?.headers).has("PAYMENT-SIGNATURE")) {
        dropped = true;
        await res.arrayBuffer();
        throw new TypeError("fetch failed: connection reset");
      }
      return res;
    };
    const { agent } = await fundedAgent(url, 10_000n, flaky);
    const a = await agent.ask("Did this survive?");
    expect(dropped).toBe(true);
    expect(a.text).toContain("Did this survive?");
    expect(backend.memory.paidTo(backend.gateway.address)).toBe(2_000n);
    expect(service.metrics.get("overwinter_idempotent_replays_total")).toBe(1);
  });
});

describe("the paying fetch with the OpenAI SDK", () => {
  it("pays a chat completion made with a plain OpenAI client, and reports a refusal's reason", async () => {
    const { backend, url } = await startService();
    const identity = await freshIdentity();
    const keys = localKeys(url);
    await keys.register(identity);
    await keys.depositEscrow(identity.address, 2_000n);
    const paying = createPayingFetch({ identity, keys, maxPrice: 5_000n });
    const client = new OpenAI({
      apiKey: "none",
      baseURL: `${url}/m/overwinter-local/v1`,
      fetch: paying.fetch,
      maxRetries: 0,
    });
    const completion = await client.chat.completions.create({
      model: "overwinter-local",
      messages: [{ role: "user", content: "plain client" }],
    });
    expect(completion.choices[0]?.message.content).toContain("plain client");
    expect(paying.lastPayment()?.requirements.scheme).toBe("pq-erc20");
    expect(backend.memory.paidTo(backend.gateway.address)).toBe(2_000n);

    // The deposit is spent: the SDK reports a connection error, the paying fetch keeps the reason.
    await expect(
      client.chat.completions.create({
        model: "overwinter-local",
        messages: [{ role: "user", content: "again" }],
      }),
    ).rejects.toThrow();
    expect(paying.lastRefusal()?.message).toMatch(/insufficient_funds/);
  });
});

describe("the real entry points", () => {
  let child: ChildProcess | undefined;
  afterEach(() => {
    child?.kill();
    child = undefined;
  });

  const root = fileURLToPath(new URL("../", import.meta.url));

  function run(script: string, env: Record<string, string>, args: string[] = []) {
    return spawn(process.execPath, ["--import", "tsx", script, ...args], {
      cwd: root,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
  }

  it("`service` in local mode and the `agent` CLI against it", async () => {
    child = run("service/src/main.ts", { OVERWINTER_MODE: "local", PORT: "0", HOST: "127.0.0.1" });
    const url = await new Promise<string>((resolve, reject) => {
      let out = "";
      child!.stdout!.on("data", (d: Buffer) => {
        out += d.toString();
        const m = /"url":"(http:\/\/[^"]+)"/.exec(out);
        if (m) resolve(m[1]!);
      });
      child!.on("exit", (code) => reject(new Error(`service exited ${code}: ${out}`)));
    });

    const agent = run("agent/src/cli.ts", { OVERWINTER_URL: url, AGENT_MNEMONIC: "" }, ["Is anybody there?"]);
    let out = "";
    agent.stdout!.on("data", (d: Buffer) => (out += d.toString()));
    agent.stderr!.on("data", (d: Buffer) => (out += d.toString()));
    const code = await new Promise<number | null>((r) => agent.on("exit", r));
    expect(code, out).toBe(0);
    expect(out).toContain("Your last message had 3 word(s): Is anybody there?");
    expect(out).toMatch(/paid 0\.002 fUSD to 0x[0-9a-f]{40} from position 1 \(pq-perennial\)/);
    expect(out).toMatch(/transaction 0x[0-9a-f]{64} \(in-memory chain/);
    expect(out).toContain("position 1 can still spend 0.008 fUSD");
  }, 60_000);

  it("`pnpm demo` runs the whole flow: 402, both schemes, sealed answers, operator view", async () => {
    const demo = run("scripts/demo.ts", {});
    let out = "";
    demo.stdout!.on("data", (d: Buffer) => (out += d.toString()));
    demo.stderr!.on("data", (d: Buffer) => (out += d.toString()));
    const code = await new Promise<number | null>((r) => demo.on("exit", r));
    expect(code, out).toBe(0);
    expect(out).toContain("402 Payment Required: pq-perennial 0.002 fUSD, pq-erc20 0.002 fUSD");
    expect(out).toMatch(/paid 0\.002 fUSD with pq-perennial, transaction 0x[0-9a-f]{64}/);
    expect(out).toMatch(/paid 0\.002 fUSD with pq-erc20, transaction 0x[0-9a-f]{64}/);
    expect(out).toContain("settled: 1 pq-perennial, 1 pq-erc20");
    expect(out).toContain("service account received 0.004 fUSD");
  }, 60_000);
});
