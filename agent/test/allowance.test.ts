import { ed25519 } from "@noble/curves/ed25519";
import { evmAuthSignBytesV2, verifyAuthenticatorLinkProof } from "@qorechain/sdk";
import { decodeFunctionData, parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import {
  DEPOSIT_FOR_SELECTOR,
  TESTNET_FUSD,
  allowanceKey,
  allowanceRule,
  depositForCalldata,
  linkMessages,
  topUpMessage,
} from "../src/allowance.js";

const ESCROW = "0xb7384fe171670fba5af74fc8f5aa99ef084025cd";
const OWNER = "qor1sfwzuq5zc35pltf0n863f57nqq7dyapj6gqlyg";
const AGENT = "0x00000000000000000000000000000000000000b2";
const terms = { escrow: ESCROW, perExecution: 4_000n, daily: 10_000n } as const;
const phrase = "test test test test test test test test test test test junk";

describe("allowance rule", () => {
  it("allows fUSD only, capped per execution and per day, and only escrow.depositFor", () => {
    expect(DEPOSIT_FOR_SELECTOR).toBe("0x2f4f21e2");
    const rule = allowanceRule(terms) as Record<string, unknown>;
    const denom = `erc20/${TESTNET_FUSD}`;
    expect(rule).toMatchObject({
      enabled: true,
      allowedDenoms: [denom],
      denomLimits: [{ denom, perTxLimit: "4000", dailyLimit: "10000" }],
      allowedEvmCalls: ["0xB7384Fe171670fbA5aF74fc8f5aa99EF084025cd/0x2f4f21e2"],
    });
  });

  it("refuses limits that bound nothing or contradict each other", () => {
    expect(() => allowanceRule({ ...terms, perExecution: 0n })).toThrow(/above zero/);
    expect(() => allowanceRule({ ...terms, perExecution: 20_000n })).toThrow(/cannot exceed/);
  });
});

describe("linking", () => {
  it("derives a stable ed25519 key from the agent's phrase", () => {
    const a = allowanceKey(phrase);
    expect(allowanceKey(phrase).publicKey).toEqual(a.publicKey);
    expect(allowanceKey(`${phrase} `).publicKey).toEqual(a.publicKey);
    expect(allowanceKey("other words").publicKey).not.toEqual(a.publicKey);
    expect(a.publicKey).toHaveLength(32);
  });

  it("builds the rule update and the registration, with a valid possession proof and an expiry", () => {
    const key = allowanceKey(phrase);
    const now = Date.UTC(2026, 10, 23);
    const { messages, expiryUnix, pubkey } = linkMessages({
      owner: OWNER,
      chainId: "qorechain-diana",
      agentPrivateKey: key.privateKey,
      terms,
      days: 7,
      now,
    });
    expect(messages.map((m) => m.typeUrl)).toEqual([
      "/qorechain.abstractaccount.v1.MsgUpdateSpendingRules",
      "/qorechain.abstractaccount.v1.MsgRegisterAuthenticator",
    ]);
    expect(expiryUnix).toBe(now / 1000 + 7 * 86_400);
    expect(pubkey).toEqual(key.publicKey);
    const register = messages[1]!.value as { possessionProof: Uint8Array; permissions: string[] };
    expect(register.permissions).toEqual(["evm"]);
    expect(
      verifyAuthenticatorLinkProof({
        chainId: "qorechain-diana",
        account: OWNER,
        scheme: "ed25519",
        pubkey,
        possessionProof: register.possessionProof,
      }),
    ).toBe(true);
    expect(() =>
      linkMessages({
        owner: OWNER,
        chainId: "qorechain-diana",
        agentPrivateKey: key.privateKey,
        terms,
        days: 31,
      }),
    ).toThrow(/1 to 30 days/);
  });
});

describe("top-up", () => {
  const key = allowanceKey(phrase);
  const base = {
    relayer: OWNER,
    chainId: "qorechain-diana",
    owner: OWNER,
    agentPrivateKey: key.privateKey,
    payer: AGENT,
    terms,
    nonce: 3n,
  } as const;

  it("calls escrow.depositFor for the agent, signed by the linked key over the v2 digest", async () => {
    const msg = await topUpMessage({ ...base, amount: 4_000n });
    expect(msg.typeUrl).toBe("/qorechain.abstractaccount.v1.MsgExecuteEVM");
    const v = msg.value as Record<string, unknown>;
    const data = v.data as Uint8Array;
    const call = decodeFunctionData({
      abi: parseAbi(["function depositFor(address payer, uint256 amount)"]),
      data: `0x${Buffer.from(data).toString("hex")}`,
    });
    expect(call.args).toEqual([AGENT, 4_000n]);
    expect(data).toEqual(depositForCalldata(AGENT, 4_000n));
    const digest = evmAuthSignBytesV2({
      chainId: "qorechain-diana",
      account: OWNER,
      pubkey: key.publicKey,
      to: String(v.to),
      value: "0",
      data,
      nonce: 3n,
      gasLimit: BigInt(String(v.gasLimit)),
    });
    expect(ed25519.verify(v.signature as Uint8Array, digest, key.publicKey)).toBe(true);
  });

  it("refuses, before signing, an amount the rule would refuse", async () => {
    await expect(topUpMessage({ ...base, amount: 4_001n })).rejects.toThrow(/per-execution limit/);
    await expect(topUpMessage({ ...base, amount: 0n })).rejects.toThrow(/above zero/);
    // Only to show the chain refusing it.
    expect((await topUpMessage({ ...base, amount: 6_000n, beyondRule: true })).typeUrl).toContain(
      "ExecuteEVM",
    );
  });
});
