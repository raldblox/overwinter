# Quickstart: the whole flow

The flow, in order: start the service; an agent with its own ML-DSA-87 key
calls `/v1/chat/completions`; it gets `402 Payment Required`; it pays, from
fUSD or from a Perennial position; it receives the sealed completion and
opens it; the operator sees the settlement on chain.

## 1. Locally, in one command

Node 22.9 or later and pnpm 10.

```bash
git clone https://github.com/raldblox/overwinter.git
cd overwinter
pnpm install && pnpm build && pnpm test
pnpm demo
```

`pnpm demo` ([`scripts/demo.ts`](../scripts/demo.ts)) runs everything in one
process on an in-memory model of the chain: real ML-DSA-87 signatures, real
ML-KEM-1024 sealing, real HTTP, money and chain in memory. Output of a run
on 22 November 2026:

```
1. Start the service (local mode: in-memory chain, deterministic local model)
   http://127.0.0.1:61081, service account 0x41a8a3153acff2b2c8a4406c582327481d177d3b
2. An agent with its own ML-DSA-87 key
   agent 0x1292f2ba0c284CAa7236379B2964B380191c4AA6: keys registered with proof of possession
   Perennial position 1 opened for it with 0.01 fUSD; 0.01 fUSD in its escrow
3. A call without payment
   402 Payment Required: pq-perennial 0.002 fUSD, pq-erc20 0.002 fUSD
   answers sealed; prompts sealed to 0x41a8a3153acff2b2c8a4406c582327481d177d3b
4. Pay from the Perennial position (pq-perennial)
   answer (opened by the agent): Local model answer. Received 1 message(s), 30 bytes, conversation digest a0c017ac41485c31. Your last message had 5 word(s): What does one call cost?
   paid 0.002 fUSD with pq-perennial, transaction 0xb15067580d41d82973c66d1ed3e23457fabf39118603ed94c511bdde8f5c15a0
   prompt sealed: true; receipt from 0x41a8a3153acff2b2c8a4406c582327481d177d3b verified
5. Pay from fUSD in the escrow (pq-erc20)
   answer (opened by the agent): Local model answer. Received 1 message(s), 25 bytes, conversation digest 7cabadbe4e8ef451. Your last message had 4 word(s): And paid from fUSD?
   paid 0.002 fUSD with pq-erc20, transaction 0x5544c4628168da83122991f22f916c8a15c9fdf817d0280676f00198c3b26c90
   prompt sealed: true; receipt from 0x41a8a3153acff2b2c8a4406c582327481d177d3b verified
6. The operator's view
   settled: 1 pq-perennial, 1 pq-erc20
   service account received 0.004 fUSD on the (in-memory) chain
   position 1 can still spend 0.008 fUSD; escrow holds 0.008 fUSD
```

The transaction hashes in local mode come from the in-memory chain; they
are not on QoreChain. The test suite runs this script and checks its output
(`test/e2e.test.ts`).

The same flow as two processes, the way a deployment runs:

```bash
pnpm service                                   # terminal 1
pnpm agent "What does one call cost?"          # terminal 2
```

## 2. On the QoreChain testnet

What you need: one account with a registered ML-DSA-87 key (possession
proven), a registered ML-KEM-1024 key, a few QOR for fees and some fUSD as
an ERC-20. The steps below use that one account as service, agent and
position owner; a deployment uses separate accounts, and the agent then
needs no QOR, because the service relays its payment and pays the gas.

Put the account's phrase in a git-ignored env file as `GATEWAY_MNEMONIC`
(or `QORE_MNEMONIC`), then run each step with it:

```bash
T="node --env-file=.env --import tsx service/scripts/testnet.ts"
$T status                 # balances, keys, window, escrow
$T window-open            # EVM window scoped to the vault, the escrow and fUSD
$T open 1 0.006           # a position: 1 fUSD principal, 0.006 fUSD in its buffer
$T deposit 0.006          # 0.006 fUSD in PQ-402's escrow
$T run <positionId> 3 3   # 3 calls paid from the position, 3 from the escrow
$T close <positionId>     # principal back to the owner
$T window-close
```

Every step that sends a transaction refuses to run if its worst-case fees
would take the account below 3 QOR (`MIN_QOR`). `run` starts the service in
testnet mode in the same process, pays it, and prints, for each call, what
the agent saw and what the operator reads back from the chain (the vault's
`Spent` event or the escrow's `Settled` event). The defaults are
Perennial's accelerated demo vault `0x496AAa4D585B97c8a26095D97Af4bBfAd473798c`,
whose rate is simulated for demonstrations and is never a return, and
PQ-402's escrow `0xb7384fe171670fba5af74fc8f5aa99ef084025cd`.

The recorded runs, with every transaction hash, are in the
[README](../README.md#on-the-testnet).

## 3. Your own agent

Point the official OpenAI SDK at the service and give it PQ-402's paying
`fetch`; [`agent/src/agent.ts`](../agent/src/agent.ts) does exactly that:

```ts
const agent = createAgent({
  serviceUrl: "http://127.0.0.1:4020",
  identity, // the agent's own ML-DSA-87 and ML-KEM-1024 keys
  keys, // reads keys and positions from the chain
  positionId: 1n, // omit to pay from fUSD in the escrow
  maxPrice: 5_000n, // never sign more than 0.005 fUSD for a call
});
const answer = await agent.ask("What does one call cost?");
console.log(answer.text, answer.payment.settlement.transaction);
```
