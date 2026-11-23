/**
 * The agent's allowance (docs/decisions/006-agent-allowance-with-chain-spending-rules.md):
 * an ed25519 key of the agent, linked to the owner's account with a spending
 * rule the chain enforces, that can only credit the agent's PQ-402 escrow
 * balance from the owner's fUSD, within a per-execution and a daily limit.
 */
import { ed25519 } from "@noble/curves/ed25519";
import { sha256 } from "@noble/hashes/sha2";
import {
  buildPhantomExecuteEvm,
  linkAuthenticatorMsgs,
  ruleBoundsEveryDenom,
  signAuthenticatorLinkEd25519,
  type EncodeObject,
  type EvmAuthDigestVersion,
  type SpendingRuleInput,
} from "@qorechain/sdk";
import { encodeFunctionData, getAddress, parseAbi, toFunctionSelector, type Hex } from "viem";

/** fUSD on the QoreChain testnet. */
export const TESTNET_FUSD = "0x97143B771D34ddb9130b807b135Ae675A5a963CA" as Hex;
/** The chain's recommended ceiling for a link's lifetime. */
export const MAX_LINK_DAYS = 30;

const escrowAbi = parseAbi(["function depositFor(address payer, uint256 amount)"]);
export const DEPOSIT_FOR_SELECTOR = toFunctionSelector("depositFor(address,uint256)");

export interface AllowanceTerms {
  /** The PQ-402 escrow the key may credit. */
  escrow: Hex;
  /** The ERC-20 it may move. Default fUSD on the testnet. */
  asset?: Hex;
  /** Most moved by one execution, atomic units. */
  perExecution: bigint;
  /** Most moved per UTC day, atomic units. */
  daily: bigint;
}

/** The agent's linked key, derived from its phrase with a fixed label, so one phrase holds all its keys. */
export function allowanceKey(mnemonic: string): { privateKey: Uint8Array; publicKey: Uint8Array } {
  const privateKey = sha256(
    new TextEncoder().encode(`overwinter agent allowance key v1\n${mnemonic.trim()}`),
  );
  return { privateKey, publicKey: ed25519.getPublicKey(privateKey) };
}

/** The one rule on the owner's account: this asset only, capped, and only `escrow.depositFor`. */
export function allowanceRule(t: AllowanceTerms): SpendingRuleInput {
  if (t.perExecution <= 0n || t.daily <= 0n) throw new Error("both limits must be above zero");
  if (t.perExecution > t.daily) throw new Error("the per-execution limit cannot exceed the daily limit");
  const asset = getAddress(t.asset ?? TESTNET_FUSD);
  const denom = `erc20/${asset}`;
  const rule = {
    id: "overwinter-agent",
    enabled: true,
    allowedDenoms: [denom],
    denomLimits: [{ denom, perTxLimit: t.perExecution.toString(), dailyLimit: t.daily.toString() }],
    allowedEvmCalls: [`${getAddress(t.escrow)}/${DEPOSIT_FOR_SELECTOR}`],
  } as SpendingRuleInput;
  if (!ruleBoundsEveryDenom(rule as never)) throw new Error("the rule does not bound every denom it allows");
  return rule;
}

/**
 * The owner's transaction that links the agent's key to the owner's account:
 * `[MsgUpdateSpendingRules, MsgRegisterAuthenticator]`, to be signed by the
 * owner. The possession proof is made with the agent's key here and checked.
 */
export function linkMessages(o: {
  owner: string;
  chainId: string;
  agentPrivateKey: Uint8Array;
  terms: AllowanceTerms;
  days: number;
  now?: number;
}): { messages: EncodeObject[]; expiryUnix: number; pubkey: Uint8Array } {
  if (!(o.days > 0 && o.days <= MAX_LINK_DAYS)) throw new Error(`a link lasts 1 to ${MAX_LINK_DAYS} days`);
  const proof = signAuthenticatorLinkEd25519({
    chainId: o.chainId,
    account: o.owner,
    privateKey: o.agentPrivateKey,
  });
  const expiryUnix = Math.floor((o.now ?? Date.now()) / 1000) + Math.round(o.days * 86_400);
  const messages = linkAuthenticatorMsgs({
    owner: o.owner,
    chainId: o.chainId,
    scheme: "ed25519",
    pubkey: proof.pubkey,
    permissions: ["evm"],
    expiryUnix,
    label: "overwinter agent",
    possessionProof: proof.possessionProof,
    spendingRule: allowanceRule(o.terms),
  });
  return { messages, expiryUnix, pubkey: proof.pubkey };
}

/** Calldata of `escrow.depositFor(payer, amount)`. */
export function depositForCalldata(payer: Hex, amount: bigint): Uint8Array {
  const hex = encodeFunctionData({ abi: escrowAbi, functionName: "depositFor", args: [payer, amount] });
  return Uint8Array.from(Buffer.from(hex.slice(2), "hex"));
}

/**
 * The agent's signed `MsgExecuteEVM` that credits its escrow balance from the
 * owner's account. A relayer broadcasts it and pays the fee. Refuses, before
 * signing, an amount the rule would refuse, unless `beyondRule` is set (to
 * show the chain refusing it).
 */
export async function topUpMessage(o: {
  relayer: string;
  chainId: string;
  owner: string;
  agentPrivateKey: Uint8Array;
  payer: Hex;
  amount: bigint;
  terms: AllowanceTerms;
  nonce: bigint;
  digestVersion?: EvmAuthDigestVersion;
  gasLimit?: bigint;
  beyondRule?: boolean;
}): Promise<EncodeObject> {
  if (o.amount <= 0n) throw new Error("the amount must be above zero");
  if (o.amount > o.terms.perExecution && !o.beyondRule) {
    throw new Error(`${o.amount} is above the per-execution limit ${o.terms.perExecution}`);
  }
  const key = o.agentPrivateKey;
  return buildPhantomExecuteEvm({
    wallet: {
      publicKey: ed25519.getPublicKey(key),
      signMessage: async (message: Uint8Array) => ed25519.sign(message, key),
    },
    relayer: o.relayer,
    chainId: o.chainId,
    account: o.owner,
    to: getAddress(o.terms.escrow),
    value: "0",
    data: depositForCalldata(o.payer, o.amount),
    gasLimit: o.gasLimit ?? 200_000n,
    nonce: o.nonce,
    digestVersion: o.digestVersion ?? "v2",
  });
}
