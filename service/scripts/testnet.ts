/**
 * Operator steps for running Overwinter on the QoreChain testnet with one
 * account as service, agent and Perennial position owner. The account's
 * phrase comes from the environment (GATEWAY_MNEMONIC, or QORE_MNEMONIC as
 * the QoreChain dapp template names it), loaded with `--env-file`; it is
 * never printed. Every step that sends a transaction first checks that the
 * account keeps at least MIN_QOR (default 3) after its worst-case fees.
 *
 *   node --env-file=<file> --import tsx service/scripts/testnet.ts <step>
 *
 *   status                     balances, keys, window, escrow, and POSITION if set
 *   window-open                EVM window scoped to the vault, the escrow and fUSD
 *   window-close
 *   open <fUSD> <fund fUSD>    approve, open a position (owner may close), fund its buffer
 *   deposit <fUSD>             approve and deposit fUSD in the PQ-402 escrow (pq-erc20)
 *   run <positionId> <n> <m>   start the service; pay n calls from the position and m from
 *                              the escrow; print what the operator sees on chain for each
 *   close <positionId>         closeByOwner, ML-DSA-87 signed: principal back to the owner
 *
 * The agent's own account and its allowance (docs/decisions/006), with the
 * agent's phrase in a second env file (AGENT_MNEMONIC, `--env-file=.env.agent`):
 *
 *   agent-keys                 write .env.agent with a new phrase if it has none; print addresses
 *   agent-fund <QOR>           owner sends the agent QOR for its two key registrations
 *   agent-register             the agent registers its ML-DSA-87 key (with proof of possession)
 *                              and its ML-KEM-1024 key
 *   agent-link <per> <day> <d> owner links the agent's allowance key: fUSD only, <per> per
 *                              execution, <day> per UTC day, escrow.depositFor only, <d> days
 *   approve-escrow <fUSD>      owner approves the escrow for at most this much
 *   agent-topup <fUSD> [beyond] the agent's key credits its escrow from the owner's account,
 *                              relayed by the owner; "beyond" skips the local check to show
 *                              the chain refusing an amount above the rule
 *   run-agent <calls>          start the service; the agent pays from its escrow
 *
 * Defaults: Perennial's accelerated demo vault (a simulated rate, for
 * demonstrations, never a return) and PQ-402's escrow; override with
 * PERENNIAL_VAULT and ESCROW_ADDRESS.
 */
import { StargateClient } from "@cosmjs/stargate";
import { mldsaSign, toHex, type Hex } from "@pq402/core";
import {
  EvmChainReader,
  perennialVaultAbi,
  pq402EscrowAbi,
  qorechainTestnet,
  viemChainOf,
} from "@pq402/scheme-qorechain";
import { evmWindowCost, evmWindowStatus } from "@qorechain/evm";
import {
  EthNativeSigner,
  buildRegisterPqcKeyMsg,
  closeEvmWindowMsg,
  deriveUnifiedAccount,
  fetchAuthNonce,
  fetchPqcStatus,
  generateMnemonic,
  getNetwork,
  msg,
  openEvmWindowMsg,
  resolveEvmAuthDigestVersion,
  signProofOfPossession,
} from "@qorechain/sdk";
import { existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  http,
  parseAbi,
  parseUnits,
  type PublicClient,
} from "viem";
import { createAgent } from "../../agent/src/agent.js";
import { allowanceKey, linkMessages, topUpMessage, type AllowanceTerms } from "../../agent/src/allowance.js";
import { createService } from "../src/app.js";
import { identityFromMnemonic } from "../src/identity.js";
import { jsonLogger } from "../src/observe.js";
import { DEFAULT_PRICES } from "../src/prices.js";
import { LocalModel } from "../src/providers/local.js";
import { testnetBackend } from "../src/testnet.js";

const VAULT = (process.env.PERENNIAL_VAULT?.trim() || "0x496AAa4D585B97c8a26095D97Af4bBfAd473798c") as Hex;
const ESCROW = (process.env.ESCROW_ADDRESS?.trim() || "0xb7384fe171670fba5af74fc8f5aa99ef084025cd") as Hex;
const FUSD = qorechainTestnet.defaultAsset.address;
const MIN_QOR = Number(process.env.MIN_QOR ?? "3");
const MAX_FEE = 150_000_000_000n; // wei per gas; the testnet asked 112.5 gwei on 22 November 2026
const PRIORITY_FEE = 1_000_000_000n;
const net = getNetwork("testnet");
const REST = qorechainTestnet.rest;
const chain = viemChainOf(qorechainTestnet);
const reader = createPublicClient({ chain, transport: http() }) as PublicClient;

const vaultAbi = parseAbi([
  "struct Heir { address account; uint16 bps; }",
  "struct OpenParams { uint256 amount; address beneficiary; uint256 payoutAmount; uint64 payoutInterval; uint64 checkInPeriod; uint64 gracePeriod; bool ownerCanClose; Heir[] heirs; uint256 bufferCap; bool budgetMode; }",
  "struct Position { address owner; address beneficiary; bool ownerCanClose; bool succeeded; bool closed; uint64 payoutInterval; uint64 checkInPeriod; uint64 gracePeriod; uint64 lastCheckIn; uint64 lastPayout; uint256 payoutAmount; uint256 principal; uint256 shares; uint256 buffer; uint256 nonce; uint256 bufferCap; bool budgetMode; uint64 windowStart; uint256 windowSpent; }",
  "function position(uint256 positionId) view returns (Position)",
  "function pendingYield(uint256 positionId) view returns (uint256)",
  "function actionMessage(uint256 positionId, uint8 action, uint256 nonce, uint256 deadline, bytes32 paramsHash) view returns (bytes)",
  "function open(OpenParams p) returns (uint256)",
  "function fund(uint256 positionId, uint256 amount)",
  "function closeByOwner(uint256 positionId, uint256 deadline, bytes signature)",
]);
const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function approve(address, uint256) returns (bool)",
]);

function phrase(): string {
  const m = process.env.GATEWAY_MNEMONIC?.trim() || process.env.QORE_MNEMONIC?.trim();
  if (!m) throw new Error("set GATEWAY_MNEMONIC (or QORE_MNEMONIC) in the env file");
  return m;
}

const fusd = (a: bigint) => `${Number(a) / 1e6} fUSD`;
const gasCost = (gas: number) => (gas * Number(MAX_FEE)) / 1e18;

async function qor(address: string): Promise<number> {
  const res = await fetch(`${REST}/cosmos/bank/v1beta1/balances/${address}`);
  const body = (await res.json()) as { balances?: { denom: string; amount: string }[] };
  return Number(body.balances?.find((b) => b.denom === "uqor")?.amount ?? "0") / 1e6;
}

/** Refuse a step whose worst-case fees would take the account below MIN_QOR. */
async function guard(address: string, worstCaseQor: number) {
  const have = await qor(address);
  if (have - worstCaseQor < MIN_QOR) {
    throw new Error(`stopping: ${have} QOR minus up to ${worstCaseQor} for this step is below ${MIN_QOR}`);
  }
  console.log(`QOR ${have} (this step costs at most ${worstCaseQor})`);
}

type Messages = Parameters<EthNativeSigner["sign"]>[0]["messages"];

async function broadcast(
  messages: Messages,
  o: { mnemonic?: string; mode?: "hybrid" | "classical" } = {},
): Promise<string> {
  const acc = await deriveUnifiedAccount(o.mnemonic ?? phrase(), 0);
  const res = await fetch(`${REST}/cosmos/auth/v1beta1/accounts/${acc.cosmos}`);
  const body = (await res.json()) as { account?: Record<string, unknown> };
  const a = (body.account?.base_account ?? body.account ?? {}) as Record<string, string>;
  const signer = new EthNativeSigner(acc, { signMode: o.mode ?? "hybrid", rest: REST });
  const transport = await StargateClient.connect(net.endpoints.rpc);
  try {
    const out = await signer.signAndBroadcast(transport, {
      chainId: net.chainId,
      accountNumber: BigInt(a.account_number ?? "0"),
      sequence: BigInt(a.sequence ?? "0"),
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

async function status() {
  const id = await identityFromMnemonic(phrase());
  const keys = new EvmChainReader({ network: qorechainTestnet, publicClient: reader });
  console.log(`account ${id.address} (${id.qor})`);
  console.log(`  QOR ${await qor(id.qor)}`);
  const balance = await reader.readContract({
    address: FUSD,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [id.address],
  });
  console.log(`  fUSD (ERC-20) ${fusd(balance)}`);
  const k = await keys.keyStatus(id.address);
  const mine = toHex(k.publicKey).toLowerCase() === toHex(id.mldsa.publicKey).toLowerCase();
  console.log(
    `  ML-DSA-87 ${k.registered ? `registered, possession ${k.possessionProven ? "proven" : "NOT proven"}${mine ? "" : ", NOT this key"}` : "not registered"}`,
  );
  const kem = await keys.kemKey(id.address).catch(() => undefined);
  console.log(
    `  ML-KEM-1024 ${kem ? (toHex(kem) === toHex(id.seal.mlkemPublicKey) ? "registered" : "registered, NOT this key") : "not registered"}`,
  );
  const inEscrow = await reader.readContract({
    address: ESCROW,
    abi: pq402EscrowAbi,
    functionName: "balanceOf",
    args: [id.address],
  });
  console.log(`  escrow ${ESCROW}: ${fusd(inEscrow)}`);
  const w = await evmWindowStatus({ rest: REST, address: id.qor });
  console.log(
    `  EVM window ${w.found ? `${w.live ? "live" : "not usable"}, ${w.remainingTxs} txs, ${w.remainingValue} uqor left` : "none"}`,
  );
  const p = process.env.POSITION?.trim();
  if (p) {
    const pos = await reader.readContract({
      address: VAULT,
      abi: vaultAbi,
      functionName: "position",
      args: [BigInt(p)],
    });
    const pending = pos.closed
      ? 0n
      : await reader.readContract({
          address: VAULT,
          abi: vaultAbi,
          functionName: "pendingYield",
          args: [BigInt(p)],
        });
    console.log(
      `  position ${p} in ${VAULT}: principal ${fusd(pos.principal)}, buffer ${fusd(pos.buffer)}, pending yield ${fusd(pending)}, nonce ${pos.nonce}, closed ${pos.closed}`,
    );
  }
}

async function windowOpen() {
  const id = await identityFromMnemonic(phrase());
  const maxTxs = 14n;
  const maxValue = evmWindowCost({ gas: 600_000n, maxFeePerGas: MAX_FEE }) * maxTxs;
  await guard(id.qor, 0.1);
  const m = openEvmWindowMsg({
    sender: id.qor,
    blocks: 3_000n,
    maxTxs,
    maxValue,
    allowedTargets: [VAULT, ESCROW, FUSD],
  });
  console.log(
    `window opened (${maxTxs} txs, ${maxValue} uqor, scoped to ${VAULT}, ${ESCROW} and ${FUSD}): ${await broadcast([m])}`,
  );
}

async function windowClose() {
  const id = await identityFromMnemonic(phrase());
  await guard(id.qor, 0.1);
  console.log(`window closed: ${await broadcast([closeEvmWindowMsg(id.qor)])}`);
}

async function wallet() {
  const id = await identityFromMnemonic(phrase());
  return { id, w: createWalletClient({ account: id.evm, chain, transport: http() }) };
}

async function send(
  label: string,
  w: Awaited<ReturnType<typeof wallet>>["w"],
  request: Parameters<typeof w.writeContract>[0],
) {
  const hash = await w.writeContract({
    ...request,
    maxFeePerGas: MAX_FEE,
    maxPriorityFeePerGas: PRIORITY_FEE,
  } as never);
  const receipt = await reader.waitForTransactionReceipt({ hash });
  console.log(`${label}: ${hash} (${receipt.status}, gas ${receipt.gasUsed})`);
  if (receipt.status !== "success") throw new Error(`${label} reverted`);
}

async function open(amount = "1", funding = "0.01") {
  const { id, w } = await wallet();
  const principal = parseUnits(amount, 6);
  const fund = parseUnits(funding, 6);
  if (principal + fund > 5_000_000n) throw new Error("this script moves at most 5 fUSD");
  await guard(id.qor, gasCost(3 * 600_000));
  await send("approve vault", w, {
    address: FUSD,
    abi: erc20Abi,
    functionName: "approve",
    args: [VAULT, principal + fund],
    gas: 80_000n,
  } as never);
  const params = {
    amount: principal,
    beneficiary: id.address,
    payoutAmount: 0n,
    payoutInterval: 3_600n,
    checkInPeriod: 30n * 86_400n,
    gracePeriod: 7n * 86_400n,
    ownerCanClose: true,
    heirs: [],
    bufferCap: 2n ** 256n - 1n,
    budgetMode: false,
  } as const;
  const { result: positionId } = await reader.simulateContract({
    account: id.evm,
    address: VAULT,
    abi: vaultAbi,
    functionName: "open",
    args: [params],
  });
  await send(`open position ${positionId} with ${fusd(principal)}`, w, {
    address: VAULT,
    abi: vaultAbi,
    functionName: "open",
    args: [params],
    gas: 600_000n,
  } as never);
  await send(`fund position ${positionId} with ${fusd(fund)}`, w, {
    address: VAULT,
    abi: vaultAbi,
    functionName: "fund",
    args: [positionId, fund],
    gas: 200_000n,
  } as never);
}

async function deposit(amount = "0.006") {
  const { id, w } = await wallet();
  const value = parseUnits(amount, 6);
  if (value > 1_000_000n) throw new Error("this script deposits at most 1 fUSD");
  await guard(id.qor, gasCost(2 * 200_000));
  await send("approve escrow", w, {
    address: FUSD,
    abi: erc20Abi,
    functionName: "approve",
    args: [ESCROW, value],
    gas: 80_000n,
  } as never);
  await send(`deposit ${fusd(value)} in the escrow`, w, {
    address: ESCROW,
    abi: pq402EscrowAbi,
    functionName: "deposit",
    args: [value],
    gas: 150_000n,
  } as never);
}

/** What the operator reads back from the chain for one settlement transaction. */
async function operatorView(tx: Hex) {
  const receipt = await reader.getTransactionReceipt({ hash: tx });
  for (const log of receipt.logs) {
    const from = log.address.toLowerCase();
    try {
      if (from === VAULT.toLowerCase()) {
        const e = decodeEventLog({ abi: perennialVaultAbi, data: log.data, topics: log.topics });
        if (e.eventName !== "Spent") continue;
        const a = e.args;
        console.log(
          `  operator: block ${receipt.blockNumber}, Spent(position ${a.positionId}, to ${a.to}, ${fusd(a.amount)}, ref ${a.ref}), gas ${receipt.gasUsed}`,
        );
      } else if (from === ESCROW.toLowerCase()) {
        const e = decodeEventLog({ abi: pq402EscrowAbi, data: log.data, topics: log.topics });
        if (e.eventName !== "Settled") continue;
        const a = e.args;
        console.log(
          `  operator: block ${receipt.blockNumber}, Settled(payer ${a.payer}, to ${a.payTo}, ${fusd(a.amount)}, request ${a.requestHash}), gas ${receipt.gasUsed}`,
        );
      }
    } catch {
      // A log this ABI does not describe.
    }
  }
}

async function run(positionArg?: string, callsArg = "3", escrowCallsArg = "0") {
  if (!positionArg) throw new Error("run <positionId> <calls from the position> <calls from the escrow>");
  const positionId = BigInt(positionArg);
  const id = await identityFromMnemonic(phrase());
  const total = Number(callsArg) + Number(escrowCallsArg);
  await guard(id.qor, gasCost(total * 350_000));
  const backend = await testnetBackend({
    mnemonic: phrase(),
    vault: VAULT,
    escrow: ESCROW,
    maxFeePerGas: MAX_FEE,
    maxPriorityFeePerGas: PRIORITY_FEE,
  });
  const service = createService({
    network: qorechainTestnet,
    chain: backend.chain,
    settler: backend.settler,
    gateway: backend.gateway,
    vault: VAULT,
    escrow: ESCROW,
    prices: DEFAULT_PRICES,
    providers: [new LocalModel()],
    logger: jsonLogger(),
  });
  const server = createServer(service.listener);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const unpaid = await fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: { "PQ402-Probe": "1" },
    });
    console.log(`unpaid call: ${unpaid.status} ${unpaid.statusText}`);
    const common = {
      serviceUrl: url,
      identity: id,
      keys: new EvmChainReader({ network: qorechainTestnet, publicClient: reader }),
      maxPrice: 5_000n,
    };
    const fromPosition = createAgent({ ...common, positionId });
    const fromEscrow = createAgent(common);
    const calls = [
      ...Array.from({ length: Number(callsArg) }, () => ["position", fromPosition] as const),
      ...Array.from({ length: Number(escrowCallsArg) }, () => ["escrow", fromEscrow] as const),
    ];
    for (const [n, [source, agent]] of calls.entries()) {
      const a = await agent.ask(`Testnet call ${n + 1}, paid from the ${source}: what did this cost?`);
      const tx = a.payment.settlement.transaction as Hex;
      console.log(`call ${n + 1}: ${a.text}`);
      console.log(
        `  agent: paid ${fusd(BigInt(a.payment.requirements.amount))} (${a.payment.requirements.scheme}) in ${tx}; prompt sealed ${a.payment.requestSealed}; receipt verified ${a.payment.receipt ? "yes" : "no"}`,
      );
      await operatorView(tx);
    }
  } finally {
    server.close();
  }
}

async function close(positionArg?: string) {
  if (!positionArg) throw new Error("close <positionId>");
  const positionId = BigInt(positionArg);
  const { id, w } = await wallet();
  await guard(id.qor, gasCost(400_000));
  const pos = await reader.readContract({
    address: VAULT,
    abi: vaultAbi,
    functionName: "position",
    args: [positionId],
  });
  const deadline = (await reader.getBlock()).timestamp + 600n;
  const message = await reader.readContract({
    address: VAULT,
    abi: vaultAbi,
    functionName: "actionMessage",
    args: [positionId, 3, pos.nonce, deadline, `0x${"00".repeat(32)}`],
  });
  const signature = toHex(
    mldsaSign(id.mldsa.secretKey, Uint8Array.from(Buffer.from(message.slice(2), "hex"))),
  );
  await send(`closeByOwner ${positionId}`, w, {
    address: VAULT,
    abi: vaultAbi,
    functionName: "closeByOwner",
    args: [positionId, deadline, signature],
    gas: 400_000n,
  } as never);
}

// ---- the agent's own account and its allowance -------------------------------

const AGENT_ENV = ".env.agent";

function agentPhrase(): string {
  const m = process.env.AGENT_MNEMONIC?.trim();
  if (!m) throw new Error(`set AGENT_MNEMONIC: run agent-keys, then add --env-file=${AGENT_ENV}`);
  return m;
}

function terms(perExecution: string, daily: string): AllowanceTerms {
  return { escrow: ESCROW, perExecution: parseUnits(perExecution, 6), daily: parseUnits(daily, 6) };
}

async function agentKeys() {
  if (!existsSync(AGENT_ENV)) {
    writeFileSync(
      AGENT_ENV,
      `# The reference agent's own account. Never commit, never share.\nAGENT_MNEMONIC=${generateMnemonic(256)}\n`,
      { mode: 0o600 },
    );
    console.log(`wrote ${AGENT_ENV}`);
    process.loadEnvFile(AGENT_ENV);
  }
  const id = await identityFromMnemonic(agentPhrase());
  console.log(`agent account ${id.address} (${id.qor})`);
  console.log(`agent allowance key ed25519 ${toHex(allowanceKey(agentPhrase()).publicKey)}`);
}

async function agentFund(amount = "0.3") {
  const owner = await identityFromMnemonic(phrase());
  const agent = await identityFromMnemonic(agentPhrase());
  const uqor = parseUnits(amount, 6);
  if (uqor > 500_000n) throw new Error("this script sends at most 0.5 QOR to the agent");
  await guard(owner.qor, 0.1 + Number(amount));
  const m = {
    typeUrl: "/cosmos.bank.v1beta1.MsgSend",
    value: {
      fromAddress: owner.qor,
      toAddress: agent.qor,
      amount: [{ denom: "uqor", amount: uqor.toString() }],
    },
  };
  console.log(`sent ${amount} QOR to ${agent.qor}: ${await broadcast([m])}`);
}

async function agentRegister() {
  const mnemonic = agentPhrase();
  const acc = await deriveUnifiedAccount(mnemonic, 0);
  const status = await fetchPqcStatus({ rest: REST, address: acc.cosmos });
  if (status.registered) {
    console.log("agent ML-DSA-87 key already registered");
  } else {
    const proofOfPossession = signProofOfPossession({
      chainId: net.chainId,
      account: acc.cosmos,
      keypair: acc.pqc,
    });
    const m = buildRegisterPqcKeyMsg(acc.cosmos, { pqcKeypair: acc.pqc, proofOfPossession });
    console.log(`agent ML-DSA-87 key registered: ${await broadcast([m], { mnemonic, mode: "classical" })}`);
  }
  const id = await identityFromMnemonic(mnemonic);
  const kem = await new EvmChainReader({ network: qorechainTestnet, publicClient: reader })
    .kemKey(id.address)
    .catch(() => undefined);
  if (kem) {
    console.log("agent ML-KEM-1024 key already registered");
  } else {
    const m = msg.pqc.registerKemKey({ sender: id.qor, algorithmId: 2, publicKey: id.seal.mlkemPublicKey });
    console.log(`agent ML-KEM-1024 key registered: ${await broadcast([m], { mnemonic })}`);
  }
}

async function agentLink(perExecution = "0.004", daily = "0.01", days = "7") {
  const owner = await identityFromMnemonic(phrase());
  await guard(owner.qor, 0.1);
  const { messages, expiryUnix, pubkey } = linkMessages({
    owner: owner.qor,
    chainId: net.chainId,
    agentPrivateKey: allowanceKey(agentPhrase()).privateKey,
    terms: terms(perExecution, daily),
    days: Number(days),
  });
  console.log(
    `allowance: fUSD only, ${perExecution} per execution, ${daily} per UTC day, ${ESCROW}.depositFor only, until ${new Date(expiryUnix * 1000).toISOString()}`,
  );
  console.log(`linked ed25519 ${toHex(pubkey)} to ${owner.qor}: ${await broadcast(messages)}`);
}

async function approveEscrow(amount = "0.02") {
  const { id, w } = await wallet();
  const value = parseUnits(amount, 6);
  if (value > 1_000_000n) throw new Error("this script approves at most 1 fUSD");
  await guard(id.qor, gasCost(80_000));
  await send(`approve the escrow for ${fusd(value)} from the owner`, w, {
    address: FUSD,
    abi: erc20Abi,
    functionName: "approve",
    args: [ESCROW, value],
    gas: 80_000n,
  } as never);
}

/** What the chain says about the authenticator execution in a delivered transaction. */
async function executionOutcome(hash: string): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const res = await fetch(`${REST}/cosmos/tx/v1beta1/txs/${hash}`);
    if (res.ok) {
      const body = (await res.json()) as {
        tx_response?: {
          code: number;
          events?: { type: string; attributes: { key: string; value: string }[] }[];
        };
      };
      const events = body.tx_response?.events ?? [];
      const failed = events.find((e) => e.type === "abstractaccount_execution_failed");
      if (failed) {
        const reason = failed.attributes.find((a) => a.key === "reason")?.value ?? "";
        return `refused by the chain (code ${body.tx_response?.code}, execution failed: ${reason})`;
      }
      return `executed (code ${body.tx_response?.code})`;
    }
    await new Promise((r) => setTimeout(r, 3_000));
  }
  return "not found yet";
}

async function agentTopUp(amount = "0.004", beyond?: string) {
  const owner = await identityFromMnemonic(phrase());
  const agent = await identityFromMnemonic(agentPhrase());
  const key = allowanceKey(agentPhrase());
  await guard(owner.qor, 0.1);
  const before = await reader.readContract({
    address: ESCROW,
    abi: pq402EscrowAbi,
    functionName: "balanceOf",
    args: [agent.address],
  });
  const { nonce } = await fetchAuthNonce({ rest: REST, address: owner.qor, pubkey: key.publicKey });
  const m = await topUpMessage({
    relayer: owner.qor,
    chainId: net.chainId,
    owner: owner.qor,
    agentPrivateKey: key.privateKey,
    payer: agent.address,
    amount: parseUnits(amount, 6),
    terms: terms(process.env.ALLOWANCE_PER_EXECUTION ?? "0.004", process.env.ALLOWANCE_DAILY ?? "0.01"),
    nonce,
    digestVersion: await resolveEvmAuthDigestVersion({ rest: REST }),
    beyondRule: beyond === "beyond",
  });
  const hash = await broadcast([m]);
  console.log(`top-up of ${amount} fUSD, linked-key nonce ${nonce}, relayed by the owner: ${hash}`);
  console.log(`  ${await executionOutcome(hash)}`);
  const after = await reader.readContract({
    address: ESCROW,
    abi: pq402EscrowAbi,
    functionName: "balanceOf",
    args: [agent.address],
  });
  console.log(`  agent's escrow balance ${fusd(before)} -> ${fusd(after)}`);
}

async function runAgent(callsArg = "2") {
  const owner = await identityFromMnemonic(phrase());
  const agent = await identityFromMnemonic(agentPhrase());
  await guard(owner.qor, gasCost(Number(callsArg) * 350_000));
  const backend = await testnetBackend({
    mnemonic: phrase(),
    escrow: ESCROW,
    maxFeePerGas: MAX_FEE,
    maxPriorityFeePerGas: PRIORITY_FEE,
  });
  const service = createService({
    network: qorechainTestnet,
    chain: backend.chain,
    settler: backend.settler,
    gateway: backend.gateway,
    escrow: ESCROW,
    prices: DEFAULT_PRICES,
    providers: [new LocalModel()],
    logger: jsonLogger(),
  });
  const server = createServer(service.listener);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const paying = createAgent({
      serviceUrl: url,
      identity: agent,
      keys: new EvmChainReader({ network: qorechainTestnet, publicClient: reader }),
      maxPrice: 5_000n,
    });
    console.log(`agent ${agent.address} pays service ${owner.address}`);
    const unpaid = await fetch(`${url}/v1/chat/completions`, {
      method: "POST",
      headers: { "PQ402-Probe": "1" },
    });
    const required = unpaid.headers.get("PAYMENT-REQUIRED");
    const offer = required
      ? (JSON.parse(Buffer.from(required, "base64").toString("utf8")) as {
          accepts: { scheme: string; amount: string }[];
        })
      : undefined;
    console.log(
      `unpaid call: ${unpaid.status} ${unpaid.statusText}${offer ? `, price ${offer.accepts.map((a) => `${fusd(BigInt(a.amount))} (${a.scheme})`).join(", ")}` : ""}`,
    );
    for (let n = 1; n <= Number(callsArg); n++) {
      const a = await paying.ask(`Call ${n} from the agent's own account: what did this cost?`);
      const tx = a.payment.settlement.transaction as Hex;
      console.log(`call ${n}: ${a.text}`);
      console.log(
        `  agent: paid ${fusd(BigInt(a.payment.requirements.amount))} (${a.payment.requirements.scheme}) in ${tx}; prompt sealed ${a.payment.requestSealed}; receipt verified ${a.payment.receipt ? "yes" : "no"}`,
      );
      await operatorView(tx);
    }
  } finally {
    server.close();
  }
}

const [step, ...args] = process.argv.slice(2);
const steps: Record<string, (...a: string[]) => Promise<void>> = {
  status,
  "window-open": windowOpen,
  "window-close": windowClose,
  open,
  deposit,
  run,
  close,
  "agent-keys": agentKeys,
  "agent-fund": agentFund,
  "agent-register": agentRegister,
  "agent-link": agentLink,
  "approve-escrow": approveEscrow,
  "agent-topup": agentTopUp,
  "run-agent": runAgent,
};
const fn = step ? steps[step] : undefined;
if (!fn) {
  console.error(`steps: ${Object.keys(steps).join(", ")}`);
  process.exit(1);
}
fn(...args).catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
