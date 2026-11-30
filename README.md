# Overwinter

**Let agents pay for your model, one call at a time.**

Overwinter is not a model provider. It is open-source software you run in
front of a model: your own, served through any OpenAI-compatible server, or a
hosted OpenAI-compatible API you already pay for.
It turns that model into an endpoint AI agents pay for one call at a time,
with no account and no API key, and it seals each answer to the agent that
paid.

```
agent ──► Overwinter (your server) ──► your model, or an upstream API
      ◄──  sealed answer + receipt  ◄──
```

![Overwinter: the claim beside a recorded testnet run](docs/cover.png)

**Demo video (1:48): <https://youtu.be/-83VMIWtyQ4>**: the service running locally, a paid call settled on the testnet, and a spend refused by the chain.

**Documentation: <https://overwinter-henna.vercel.app>**: a quickstart that runs
on your machine in under 5 minutes with no funds, guides, concepts, the API
reference and the recorded testnet runs.

## The problem

An agent that calls language models needs an API account, which it cannot
open, and a key, which it then holds. A shared API key is an unlimited credit
line for whoever copies it; a funded wallet gives its whole balance to
whoever steals the wallet's key. Neither says how much the agent may spend,
on what, or for how long. And if you serve a model, you cannot sell it to
agents without giving each of them an account.

## What Overwinter does

You run Overwinter on your server, in front of your model or of an upstream
API (it holds the upstream key; agents never see it). It speaks the OpenAI
chat completions API. A call without payment is answered `402 Payment
Required` with a fixed price for that call (0.002 fUSD for the default
model). The agent pays for exactly that call with a post-quantum signature,
settled on QoreChain to your account, and gets the answer encrypted to a key
only it holds. There is nothing to sign up for and no key to leak.

The agent keeps the official OpenAI SDK; only its `fetch` changes:

```ts
const agent = createAgent({
  serviceUrl: "https://your-overwinter.example",
  identity, // the agent's own ML-DSA-87 and ML-KEM-1024 keys
  keys: chainKeys(), // reads keys and balances from QoreChain
  maxPrice: 5_000n, // never sign more than 0.005 fUSD for one call
});
const answer = await agent.ask("What does one call cost?");
// answer.text, answer.payment.settlement.transaction
```

The agent pays in one of two ways, both on QoreChain:

- **From a deposit**: fUSD the agent holds in an escrow contract, one signed
  payment per call. Its owner can let it top the deposit up from the owner's
  account through a key the chain limits (below).
- **From an on-chain budget**: a vault position that releases at most a set
  amount, each call being one signed spend from it.

## How a call works

```
agent (OpenAI SDK + paying fetch)                        Overwinter
  │ POST /m/<model>/v1/chat/completions   (no body yet)        │
  │ ─────────────────────────────────────────────────────────▶ │ price list → per-call quote
  │ 402: price, how to pay, the service's account               │
  │ ◀───────────────────────────────────────────────────────── │
  │ seal the prompt to the service's ML-KEM-1024 key (from the chain)
  │ sign a payment bound to hash(method, path, sealed prompt) with ML-DSA-87
  │ ─────────────────────────────────────────────────────────▶ │ limits → check the payment against the chain
  │                                                            │ open the prompt → model
  │                                                            │ seal the answer to the agent's ML-KEM-1024 key
  │                                                            │ settle on chain (the service pays the gas)
  │ 200: sealed answer + receipt signed with ML-DSA-87         │
  │ ◀───────────────────────────────────────────────────────── │
  │ check the receipt with the service's on-chain key; open the answer
```

**Authenticated messages, both ways.** Every paid request carries the
agent's ML-DSA-87 signature over a payment bound to the request's method,
path and sealed body; the service refuses one that does not match the bytes
it received, a replay, or a key the chain does not hold for the payer.
Every answer is sealed to the agent's registered ML-KEM-1024 key and comes
with a receipt signed by the service's registered ML-DSA-87 key, binding the
request, the exact response bytes and the settlement transaction; the agent
refuses an answer whose receipt does not verify. Code: the paying fetch in
[`agent/src/agent.ts`](agent/src/agent.ts) (`createAgent`), the payment gate
in [`service/src/app.ts`](service/src/app.ts) (`createService`), both built on
the PQ-402 packages. Tests: a tampered body is refused
(`service/test/observe.test.ts`), a paid answer is sealed and its receipt
verified (`service/test/service.test.ts`, `test/e2e.test.ts`).

**Pricing.** The price is fixed before the model runs: each model has its own
base path, and its price is the worst case (largest prompt it accepts, most
output it will produce) at the provider's token rates, plus margin and gas.
The service enforces both caps, so a call cannot cost the agent more than
quoted. [ADR 001](docs/decisions/001-price-each-call-at-its-worst-case.md)

**Settlement.** A refused or failed call settles nothing; a paid answer is
released only once its payment is on chain; an identical retry of a paid call
gets the same sealed answer without paying twice; no refunds are needed.
[ADR 002](docs/decisions/002-settle-before-releasing-the-answer.md)

**Logs** carry payments and sizes, never prompts, answers, payment headers or
keys. [ADR 004](docs/decisions/004-log-payments-never-content.md)
**Abuse limits** run before any payment is examined and none of them
charges. [ADR 005](docs/decisions/005-abuse-limits.md)

**Providers.** Any OpenAI-compatible upstream (key in `UPSTREAM_API_KEY`,
held by the service's operator, who is paid in fUSD and pays the provider:
[ADR 003](docs/decisions/003-the-operator-pays-upstream.md)), and a
deterministic local model that is not a language model: it reports what it
received, so the whole flow runs without paying anyone.

## Limits the chain enforces on the agent

The agent never holds its owner's key. It has two keys of its own:

| Key | What it can do | Limited by |
|---|---|---|
| The agent's account key (ML-DSA-87) | sign one payment per call from its escrow deposit | the price it agreed to; the deposit's balance |
| The agent's allowance key (ed25519), linked to the owner's account | credit the agent's escrow deposit from the owner's fUSD | a spending rule the chain enforces: fUSD only, at most a set amount per execution and per UTC day, only the escrow's `depositFor`, until an expiry; the owner can revoke it at once |

The allowance is QoreChain's account abstraction: the owner links the key
once with `MsgUpdateSpendingRules` and `MsgRegisterAuthenticator`; the agent
signs each top-up as a `MsgExecuteEVM` that a relayer broadcasts, so the key
needs no QOR and no EVM window; the chain meters the fUSD the call actually
moves and refuses anything outside the rule.
[ADR 006](docs/decisions/006-agent-allowance-with-chain-spending-rules.md),
code in [`agent/src/allowance.ts`](agent/src/allowance.ts), tests in
`agent/test/allowance.test.ts`. The service's own transactions run inside an
EVM window scoped to the escrow, the vault and fUSD, bounded in blocks,
transactions and value.

On the testnet, 23 November 2026: a top-up of 0.004 fUSD within the rule
executed, a top-up of 0.006 fUSD was refused by the chain ("per-tx limit
… exceeded (attempted 6000): spending limit exceeded"), and the agent's own
account then paid two calls from what the allowance had deposited.
[Hashes below](#the-agents-own-account-and-its-allowance-23-november-2026);
steps `agent-fund`, `agent-register`, `agent-link`, `approve-escrow`,
`agent-topup`, `run-agent` in [`service/scripts/testnet.ts`](service/scripts/testnet.ts).

### Where the payment signature is checked on chain

Each paid call settles through `PQ402Escrow.settle`
([source](https://github.com/raldblox/pq-402/blob/f2e763681983e6c390f233799f7a3508d55e4ddf/contracts/src/PQ402Escrow.sol#L102-L115)), the escrow from
[PQ-402](https://github.com/raldblox/pq-402). It reads the payer's proven
ML-DSA-87 key from the `pqcKeyStatus` precompile (`0x…0a02`) and checks the
payment signature with the `pqcVerify` precompile (`0x…0a01`) before any fUSD
moves; funds go only to the payee the agent signed. A classical key, or a
payment signed for another request, settles nothing. On the testnet, call 1
from the agent's own account:
`0xda2abaac93ddbcee941c289b58d7dcf19c54f5b49169919bcac838ca59c639f4`
(`Settled`, 253,256 gas).

## Quickstart

Node 22.9 or later (checked on Node 24) and pnpm 10. Run as written on
22 November 2026:

```bash
git clone https://github.com/raldblox/overwinter.git
cd overwinter
pnpm install
pnpm build
pnpm test

# everything in one process: the service, an agent with its own keys, a 402,
# a payment from a budget and one from a deposit, sealed answers, what settled
pnpm demo

# or as two processes, the way a deployment runs
pnpm service                                    # terminal 1
pnpm agent "What does one call cost?"           # terminal 2
```

Local mode runs an in-memory model of the chain: the ML-DSA-87 signatures and
ML-KEM-1024 sealing are real, the chain and the money are not. The full flow,
locally and on the testnet, is in [docs/quickstart.md](docs/quickstart.md);
configuration in [`.env.example`](.env.example).

Endpoints: `POST /v1/chat/completions` (default model),
`POST /m/<model>/v1/chat/completions`, `GET /v1/models` (prices, caps, base
paths; free), `GET /health` (503 when the chain cannot be read),
`GET /metrics` (Prometheus). Not supported: streaming (an answer is sealed
and settled whole), tools, `n > 1`, non-text content.

Container: `docker build -t overwinter .` then
`docker run -p 4020:4020 overwinter`. The image has not been built yet; the
bundle it copies was built and started locally.

Packages (publish-ready, not published): `@pq-apps/overwinter` (the service)
and `@pq-apps/overwinter-agent` (the paying client).

## Addresses

QoreChain testnet (`qorechain-diana`, EVM chain id 9800).

| Address | What it is |
|---|---|
| `qor1sfwzuq5zc35pltf0n863f57nqq7dyapj6gqlyg` (`0x825c2e0282c4681fad2f99F514d3D3003cd27432`) | the service's account (paid, relays settlements and top-ups, pays gas) and the agent's owner (links and funds the allowance); in the first two runs it also played the agent |
| `qor1mru8pt69vrsenpad4rhe4gkldnpsel6sqvqhlg` (`0xd8f870af4560E19987adA8ef9Aa2Df6cc30cFF50`) | the reference agent's own account: its own registered ML-DSA-87 and ML-KEM-1024 keys; pays the service from its escrow deposit |
| ed25519 `7a2341c35a44ee257a8b5bf4518982d6d5ea5a8bbc2776d89bd1ebe97afee00c` | the agent's allowance key, linked to the owner's account under the spending rule until 21 December 2026 (re-linked 30 November, below) |
| `0xb7384fe171670fba5af74fc8f5aa99ef084025cd` | the escrow contract deposits are paid from |
| `0x496AAa4D585B97c8a26095D97Af4bBfAd473798c` | the budget vault used for the budget payments (accelerated test rate) |
| `0x97143B771D34ddb9130b807b135Ae675A5a963CA` | fUSD, the testnet dollar token |

## On the testnet

### The agent's own account and its allowance, 23 November 2026

The owner's account linked the agent's ed25519 allowance key with the rule
fUSD only, 0.004 per execution, 0.01 per UTC day, only the escrow's
`depositFor`, until 30 November 2026. The chain's own record, read back
afterwards from `/qorechain/abstractaccount/v1/accounts/qor1sfwz…lyg/`:
rule `overwinter-agent` with `denom_limits` per_tx 4000 / daily 10000 and
`allowed_evm_calls` `0xB738…25cd/0x2f4f21e2`; authenticator ed25519
`7a2341c3…e00c`, permission `evm`, expiry 1795997762. Each top-up was signed
by that key and relayed by the owner's account; the agent's own account then
paid the service.

The link was renewed with the same rule on 30 November 2026, so the
allowance stays in force until 21 December 2026 08:43 UTC:
`MsgUpdateSpendingRules` and `MsgRegisterAuthenticator` in
`9633194F83ED5EBF71226C4E7819AAC7D44652864F431C5615BD731B5A7A974F` (code 0).
Step `agent-link 0.004 0.01 21` in [`service/scripts/testnet.ts`](service/scripts/testnet.ts).

| Step | Transaction | Result |
|---|---|---|
| EVM window for the owner's account, scoped to the vault, the escrow and fUSD | `54DDEF5F8B359BCF6B0DD4A76275122A529FFEED67738BD9EF5FB49FF48F1D91` | opened |
| owner sends the agent 0.3 QOR for its key registrations | `F3A3FF89FEEE4193FAD53E175B19923925C321146A48D783B1582D8846CE1669` | sent |
| agent registers its ML-DSA-87 key, with proof of possession | `693F0844F07235925996E95BBCA162FD6B30F2C053604F4E499F73A6251E6A14` | registered, possession proven |
| agent registers its ML-KEM-1024 key | `E0C8C12D80A5CC6D2EEB111F4DAEBDD9C7470ED59943219D747AA23DD64127DC` | registered |
| owner links the allowance key with the spending rule | `7789DC8E32340D4A4271F178F720E9CA542570CEA6C9677A9638601BBCB0DE99` | linked |
| owner approves the escrow for 0.02 fUSD | `0x7c07282ac5306e585c5f51be667eb02771289bfd232dd51990ce2e39687d5457` | 46,318 gas |
| allowance key: `depositFor(agent, 0.004 fUSD)`, within the rule | `3E4C128E7D45DD54CD103D82AFB9FDE14EDA8F0E8DE745EF99D1B12985AD9D89` | executed; agent's escrow 0 → 0.004 fUSD |
| allowance key: `depositFor(agent, 0.006 fUSD)`, above the rule | `A3F268B27F383616A8ADC4A28710E97731D6DDA3D100DFEADA26ADBD811857B4` | **refused by the chain**: "per-tx limit 4000erc20/0x9714…63CA exceeded (attempted 6000): spending limit exceeded"; escrow unchanged |
| agent pays call 1 from its escrow: `Settled` 0.002 fUSD | `0xda2abaac93ddbcee941c289b58d7dcf19c54f5b49169919bcac838ca59c639f4` | 253,256 gas |
| agent pays call 2 | `0x3f58d3a8cbcc5b2a017091086b002178d4067b96c1c27722e134411be8efd8c7` | 243,716 gas |
| window closed | `6B5059FBCD19661DC5FCD45D89075D66AEE18DC873EFC8D1D04B4D4B2C72FF57` | closed |

The refused execution is in a block like any other transaction (code 0) and
the chain reports it as a failed execution with the event
`abstractaccount_execution_failed`, consuming the key's nonce; nothing moved.
Afterwards: the agent's escrow 0 fUSD, the owner's escrow allowance 0.016
fUSD (only the executed 0.004 was drawn), the owner's fUSD 219.090933 (0.004
out through the allowance, 0.004 back as the two payments), owner QOR
13.57514 → 12.620268, agent QOR 0.3 → 0.1.

### Paying from a budget and from a deposit, 22 November 2026

An unpaid request got `402`, then six paid calls: three from a position in a
budget vault whose rate is accelerated for demonstrations (simulated, never a
return) and three from fUSD in the escrow. For each call the agent's prompt
was sealed, the receipt verified against the service's on-chain key and the
answer opened; the operator read the vault's `Spent` or the escrow's
`Settled` event back from the transaction (blocks 10,556,241 to 10,556,327).
The answers came from the local model.

| Step | Transaction | Gas |
|---|---|---|
| EVM window, scoped to the vault, the escrow and fUSD | `57C3DDBFBD64AD4574CF0FA7683A0694A1D381B36C87EBD28F4A4F7A6191A2EE` | native |
| approve 1.006 fUSD to the vault | `0x0fb1a93f0cf27474065dfe3510d8863f3bf3abc38fe5f6a5e04d9e5a145efd25` | 46,330 |
| open position 2, 1 fUSD, owner may close | `0x4608f826b92dc14bcf07b456bd69381a0fa5d8466e9136b09fd9f426f56870a3` | 300,000 |
| fund its buffer, 0.006 fUSD | `0x2046f4f555e5af1cc2a91bdf1d6a4a2404d69e52ddec7cba18d95f0d31429267` | 100,000 |
| approve 0.006 fUSD to the escrow | `0xf0842ebb5844f677dbfb8a710cc8bd266b1fe41a75f7d57ecf2b1c67570ae3a9` | 46,318 |
| deposit 0.006 fUSD in the escrow | `0xb16d61aa6a9b25ee1cab14ee86622c456d45c9a2bd8ce1db383f3e9d9f7851f3` | 83,910 |
| call 1, from the budget: `Spent` 0.002 fUSD | `0xa4cfc0b4fd99e9132e0927ac0a4319d4d2f866b414582e44e0dca28fe9b98ec5` | 316,807 |
| call 2, from the budget | `0x9c865397b51a0a08d7e8c22c7979d56e6cfb885d36adf87eaba82a00b1849366` | 299,983 |
| call 3, from the budget | `0x21a3381d94edd7272dec510fa19516d519d0d2dfef073377985b5415b9a96ecb` | 299,887 |
| call 4, from the deposit: `Settled` 0.002 fUSD | `0x546e6b5a04314344f94cc60c9d7b2d352c7b1f80a300325e7a2f322ae90f0f71` | 253,316 |
| call 5, from the deposit | `0x26e1f8192b0f7843af7a25ba4fd489eac66416c475532ec77396fd97cdacaee8` | 253,280 |
| call 6, from the deposit | `0xfb2b851bb457dd11126745e710b632c82b1f4786f8c11edd5ebb391a943dd379` | 243,848 |
| close position 2, ML-DSA-87 signed | `0x0c47b977000176a4e4715c348c08291ecef0e3459f02eda2ebac16dbb2197563` | 288,578 |
| window closed | `6650A7E2510EB700BBE192CE64EC30018FDA9628D59643A91390130CCA020D9B` | native |

Balance: QOR 5.112034 → 4.656276 (fees); fUSD 219.09579 → 219.096933, the
0.001143 difference being the vault's simulated yield, returned with the
principal.

### First run, a budget without yield, 22 November 2026

Vault `0x76DAC5461fF361f911e5F39810c9455a6180C180`, position 1: window
`1F7B313542234B52016615861DE511CE5624EC0FEAB29510318ED6E128F7684E`, approve
`0x5dffcd5cc027cd24c93e961f7dde5be295ea5d8eb7aed5f5a24a078a879e4ef3`, open
`0xc75a8cbc16932f04f93a33c1331b3d80eaafeb900a56540d366643d59d496672`, fund
`0x76b78d35041965ca89fb18896c2272ed293fc076b5677732c40dce3e101120a0`, three
paid calls `0xf8c32a815791aa8ace77264ecc92cb5fbe8b1c15bf21e122ea6c596cf31e4bb5`
(277,687 gas), `0x48c8181d268c5fb1d3eba8b4a24f301bfc50f87979143f7a7d0b6aa3b86444a2`
(260,707), `0x72b2c0dfe4038cadd7370ba67911c42ccead716953fef3fe14510a6854b18db7`
(260,731), close `0xd8c14acc62565524c6264440984c4324f7632c4c83c360363f2cf3db6c0b22db`,
window closed `945E681F35A844CDF9AF2581010F8D7420DE79A3D4F07F2E564FB07FAC2E2A6A`.
QOR 5.772295 → 5.417442; fUSD unchanged.

### What a call costs to settle

A budget spend used 260,000 to 317,000 gas and an escrow settlement 244,000 to
253,000. At the 112.5 gwei the testnet asked on 22 November, 260,000 gas is
about 0.029 QOR, which at the fUSD/QOR pool rate (about 0.081 fUSD per QOR) is
more than the 0.002 fUSD call it settles; an operator prices gas in
(`settlementFee`, [ADR 001](docs/decisions/001-price-each-call-at-its-worst-case.md)).

## Status

| Part | Tested | On the testnet |
|---|---|---|
| Paid chat completions, both ways to pay, sealing, receipts | unit and end-to-end tests over real HTTP (68 tests) | eleven paid calls settled (above) |
| Pricing, limits, retries, logs, metrics | unit and service tests | the service ran in testnet mode for the runs above |
| The agent's allowance under the chain's spending rules | unit tests: rule, link messages and proof, signed top-up | linked; a top-up within the rule executed, one above it refused by the chain (above) |
| Local mode | in-memory chain, real cryptography | n/a |

The post-quantum precompiles and the key registry Overwinter relies on, and
the account-abstraction module, exist on the QoreChain testnet, not on
mainnet. fUSD and QOR are test tokens.

## Layout

| Path | What |
|---|---|
| [`service/`](service) | the service: price list, providers, payment gate, limits, retries, logs, metrics, local and testnet modes, testnet steps |
| [`agent/`](agent) | the paying client: the agent's own keys, the OpenAI SDK over a paying fetch, the allowance |
| [`test/`](test) | end to end: the agent against the local service, the real entry points and `pnpm demo` |
| [`scripts/`](scripts) | `demo.ts`, the whole flow in one process; `brand.ts`, the cover and link preview |
| [`docs-site/`](docs-site) | the documentation site (Astro Starlight); its code samples in `docs-site/examples/` are type-checked and run in CI |
| [`site/`](site) | the earlier one-page record of a run; source of the cover image |
| [`docs/decisions/`](docs/decisions) | pricing, settlement, upstream payment, logging, limits, the allowance |
| [`docs/threat-model.md`](docs/threat-model.md) | what is defended and what is not |

## Works with

- The payment and sealing protocol is **PQ-402**, a separate project that
  extends x402 with ML-DSA-87 payments and ML-KEM-1024 sealing:
  <https://github.com/raldblox/pq-402>. Overwinter uses its published packages.
- The on-chain budget in the second way to pay is a position of
  **Perennial**, a separate project: a budget an agent spends and nobody can
  steal, limited by its vault: <https://github.com/raldblox/perennial>.
  Overwinter works without it, paying from a deposit.

## Credits

- PQ-402 (MIT): `@pq402/server`, `@pq402/client`, `@pq402/scheme-qorechain`,
  `@pq402/core`.
- [x402](https://github.com/x402-foundation/x402) (Apache-2.0): `@x402/core`.
- QoreChain kits (Apache-2.0): `@qorechain/sdk` (accounts, EVM windows,
  authenticators and spending rules), `@qorechain/qoreseal` (ML-KEM-1024
  keys), `@qorechain/evm` (EVM window cost and status).
- [OpenAI Node SDK](https://github.com/openai/openai-node) (Apache-2.0), used
  unchanged by the agent; [viem](https://viem.sh) (MIT);
  [noble-curves and noble-hashes](https://paulmillr.com/noble/) (MIT).
- How this repository was written: [AI_USAGE.md](AI_USAGE.md).

## License

[MIT](LICENSE)
