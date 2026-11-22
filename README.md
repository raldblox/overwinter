# Overwinter

**Inference an agent pays for per call, with no account and no API key;
the answer is sealed to the agent.** Overwinter is an inference service with
an OpenAI-compatible endpoint. Each call costs a fixed price, quoted up front
(0.002 fUSD for the default model). The agent pays it from its own budget
on QoreChain with a post-quantum signature, and gets its answer back
encrypted to a key only it holds.

![Overwinter: the claim beside a recorded testnet run](docs/cover.png)

## What it does

An agent points the official OpenAI SDK at Overwinter and asks a question:

```ts
const client = new OpenAI({ apiKey: "none", baseURL: "https://overwinter.example/m/small/v1", fetch: paying });
await client.chat.completions.create({ model: "small", messages: [{ role: "user", content: "…" }] });
```

`paying` is [PQ-402](https://github.com/raldblox/pq-402)'s paying `fetch`.
Underneath that one call:

1. The service answers `402 Payment Required` with the price and the ways it
   accepts payment.
2. The agent encrypts its prompt to the service's ML-KEM-1024 key, read from
   QoreChain's key registry, and signs a payment for exactly that request
   with its ML-DSA-87 key.
3. The service checks the payment against the chain, runs the model,
   encrypts the answer to the agent's registered key, settles the payment on
   chain (paying the gas itself), and only then releases the answer, with a
   receipt signed by its own ML-DSA-87 key.
4. The agent checks the receipt and opens the answer.

The money comes from a [Perennial](https://github.com/raldblox/perennial)
position: **a budget for AI inference that an agent spends and nobody can
steal.** The agent spends it with its own key, inside a limit the vault
enforces; every instruction needs an ML-DSA-87 signature checked in the
contract, so a recovered classical key moves nothing. Each paid call is one
`spend` from that position. An agent can also pay from an fUSD deposit in
PQ-402's escrow.

What it looks like (local mode, run on 22 November 2026):

```
agent 0xc5Eb9aAb389DAc0A4204c030C7173534EF74032C (qor1ch4e42ecnkkq5ssycqcvw9e4xnhhgqevq9xx2t)
local chain: keys registered, position 1 opened with 0.01 fUSD for this agent
Local model answer. Received 1 message(s), 30 bytes, conversation digest a0c017ac41485c31. Your last message had 5 word(s): What does one call cost?
paid 0.002 fUSD to 0x5a35c186a7c7b74c2f8f3e05ff6d805c6b286b23 from position 1 (pq-perennial)
  transaction 0xb15067580d41d82973c66d1ed3e23457fabf39118603ed94c511bdde8f5c15a0
  prompt sealed: true; receipt signed by 0x5a35c186a7c7b74c2f8f3e05ff6d805c6b286b23, verified against its on-chain key
  tokens: 5 in, 22 out
  position 1 can still spend 0.008 fUSD (next action nonce 1)
```

(The agent now labels a local transaction "in-memory chain, not on
QoreChain"; the testnet run below has real hashes.)

## Why

- **No account, no key to leak.** Model APIs want an account, a card and a
  bearer key. An autonomous agent holding a provider key holds an unlimited
  credit line. Here it holds only a budget with a ceiling, and a payment is
  valid for one request.
- **Its money is where it is.** An agent's funds on QoreChain are fUSD;
  providers bill in dollars on other rails. Overwinter is the merchant in
  between: paid in fUSD per call, it pays the provider its own way
  ([ADR 003](docs/decisions/003-the-operator-pays-upstream.md)).
- **Post-quantum end to end.** The payment is an ML-DSA-87 signature
  verified on chain; the prompt and the answer are sealed with ML-KEM-1024.
  Traffic recorded today cannot be opened, and payments cannot be forged,
  by a quantum computer later.
- **A budget that can last.** At 0.002 fUSD a call, a Perennial position that
  earns 5% a year on 500 fUSD, after its 1.15 safety margin, has about
  21.7 fUSD a year to spend: roughly one call an hour, lasting indefinitely
  while the yield covers the spend. Without yield, 500 fUSD is 250,000 calls.

## How it works

```
agent (OpenAI SDK + PQ-402 fetch)                    Overwinter service
  │ POST /m/<model>/v1/chat/completions  (probe, no body)  │
  │ ─────────────────────────────────────────────────────▶ │ price list → per-call quote
  │ 402: pq-perennial | pq-erc20, 0.002 fUSD, sealing      │
  │ ◀───────────────────────────────────────────────────── │
  │ seal prompt to service's KEM key (from the chain)      │
  │ sign spend(position, service, 0.002, ref=request hash) │
  │ ─────────────────────────────────────────────────────▶ │ limits → verify payment against the chain
  │                                                        │ open prompt → provider (local or upstream)
  │                                                        │ seal answer to agent's KEM key
  │                                                        │ relay vault.spend(...) → Spent event
  │ 200 sealed answer + receipt (tx hash, response hash)   │ sign receipt
  │ ◀───────────────────────────────────────────────────── │
  │ verify receipt with service's on-chain key; open       │
```

- **Price before the model runs.** The price must be known from the URL
  alone (the prompt is sealed), so each model has its own base path and its
  quote is its worst case: the largest prompt it accepts and the most output
  it will produce, at the provider's per-token rates, plus margin and gas.
  The service enforces both caps, so the answer cannot cost more than
  quoted; a provider that ignores the cap costs the service, never the
  agent. [ADR 001](docs/decisions/001-price-each-call-at-its-worst-case.md)
- **Settle before releasing.** A refused or failed call settles nothing. A
  paid answer is released only once the payment is on chain. An identical
  retry of a paid call (dropped connection) gets the same sealed answer
  again without paying twice. No refunds.
  [ADR 002](docs/decisions/002-settle-before-releasing-the-answer.md)
- **Logs carry payments, never content.** Payer, scheme, amount,
  transaction and token counts; never prompts, answers, payment headers or
  keys. [ADR 004](docs/decisions/004-log-payments-never-content.md)
- **Limits.** Body size, requests per address, paid calls at once, one call
  in flight per payer, prompt size, output cap, upstream timeout. None of
  them charges. [ADR 005](docs/decisions/005-abuse-limits.md)
- **Providers.** One interface; two adapters: any OpenAI-compatible upstream
  (key from `UPSTREAM_API_KEY`), and a deterministic local model, which is
  not a language model: it reports what it received, so the paid round trip
  runs end to end without paying anyone.

Endpoints: `POST /v1/chat/completions` (default model),
`POST /m/<model>/v1/chat/completions`, `GET /v1/models` (prices, caps, base
paths; free), `GET /health` (503 when the chain cannot be read),
`GET /metrics` (Prometheus).

Not supported: streaming (an answer is sealed and settled whole), tools,
`n > 1`, non-text content.

## Quickstart

The whole flow, locally and on the testnet, step by step:
[docs/quickstart.md](docs/quickstart.md). The short version, with Node 22.9 or
later (checked on Node 24) and pnpm 10, run as written on 22 November 2026:

```bash
git clone https://github.com/raldblox/overwinter.git
cd overwinter
pnpm install
pnpm build
pnpm test

# terminal 1: the service in local mode (in-memory chain, local model)
pnpm service

# terminal 2: a fresh agent registers its keys, gets a position with
# 0.01 fUSD, and pays for each question
pnpm agent "What does one call cost?" "And a second one?"

# or everything in one process: 402, pay from a position and from fUSD,
# sealed answers, what the operator saw settle
pnpm demo
```

Local mode runs PQ-402's in-memory model of the chain: the ML-DSA-87
signatures and ML-KEM-1024 sealing are real, the chain and the money are
not, and the agent trusts the service for the service's own keys (the
testnet reads them from the chain). Configuration is in
[`.env.example`](.env.example). With `UPSTREAM_BASE_URL` and
`UPSTREAM_API_KEY` set, the `small` model is sold through that upstream.

Container: `docker build -t overwinter .` then
`docker run -p 4020:4020 overwinter`. The image has not been built yet:
the `pnpm deploy` bundle it copies was built and started locally, the
Docker build itself was not run.

## On the testnet

QoreChain testnet (`qorechain-diana`, EVM chain id 9800). One account,
`0x825c2e0282c4681fad2f99F514d3D3003cd27432`
(`qor1sfwzuq5zc35pltf0n863f57nqq7dyapj6gqlyg`), played every part: position
owner, agent (with registered ML-DSA-87 and ML-KEM-1024 keys) and service
(paid, relaying settlements and paying their gas), so every payment
returned to it. The answers came from the local model. Each step is a
command of [`service/scripts/testnet.ts`](service/scripts/testnet.ts)
([quickstart](docs/quickstart.md#2-on-the-qorechain-testnet)).

### Both ways to pay, 22 November 2026

Perennial's accelerated demo vault
`0x496AAa4D585B97c8a26095D97Af4bBfAd473798c` (its rate is simulated for
demonstrations and is never a return), PQ-402's escrow
`0xb7384fe171670fba5af74fc8f5aa99ef084025cd`, fUSD
`0x97143B771D34ddb9130b807b135Ae675A5a963CA`.

| Step | Transaction | Gas |
|---|---|---|
| EVM window, scoped to the vault, the escrow and fUSD | `57C3DDBFBD64AD4574CF0FA7683A0694A1D381B36C87EBD28F4A4F7A6191A2EE` | native |
| approve 1.006 fUSD to the vault | `0x0fb1a93f0cf27474065dfe3510d8863f3bf3abc38fe5f6a5e04d9e5a145efd25` | 46,330 |
| open position 2, 1 fUSD, owner may close | `0x4608f826b92dc14bcf07b456bd69381a0fa5d8466e9136b09fd9f426f56870a3` | 300,000 |
| fund its buffer, 0.006 fUSD | `0x2046f4f555e5af1cc2a91bdf1d6a4a2404d69e52ddec7cba18d95f0d31429267` | 100,000 |
| approve 0.006 fUSD to the escrow | `0xf0842ebb5844f677dbfb8a710cc8bd266b1fe41a75f7d57ecf2b1c67570ae3a9` | 46,318 |
| deposit 0.006 fUSD in the escrow | `0xb16d61aa6a9b25ee1cab14ee86622c456d45c9a2bd8ce1db383f3e9d9f7851f3` | 83,910 |
| call 1, from the position: `Spent` 0.002 fUSD | `0xa4cfc0b4fd99e9132e0927ac0a4319d4d2f866b414582e44e0dca28fe9b98ec5` | 316,807 |
| call 2, from the position | `0x9c865397b51a0a08d7e8c22c7979d56e6cfb885d36adf87eaba82a00b1849366` | 299,983 |
| call 3, from the position | `0x21a3381d94edd7272dec510fa19516d519d0d2dfef073377985b5415b9a96ecb` | 299,887 |
| call 4, from fUSD: `Settled` 0.002 fUSD | `0x546e6b5a04314344f94cc60c9d7b2d352c7b1f80a300325e7a2f322ae90f0f71` | 253,316 |
| call 5, from fUSD | `0x26e1f8192b0f7843af7a25ba4fd489eac66416c475532ec77396fd97cdacaee8` | 253,280 |
| call 6, from fUSD | `0xfb2b851bb457dd11126745e710b632c82b1f4786f8c11edd5ebb391a943dd379` | 243,848 |
| `closeByOwner` position 2, ML-DSA-87 signed | `0x0c47b977000176a4e4715c348c08291ecef0e3459f02eda2ebac16dbb2197563` | 288,578 |
| window closed | `6650A7E2510EB700BBE192CE64EC30018FDA9628D59643A91390130CCA020D9B` | native |

Before the calls, an unpaid request got `402 Payment Required`. For each
call the agent saw its prompt sealed, the receipt verified against the
service's on-chain key and the answer opened, and the operator read the
vault's `Spent` or the escrow's `Settled` event back from the transaction
receipt (blocks 10,556,241 to 10,556,327). Account balance: QOR 5.112034 →
4.656276 (fees); fUSD 219.09579 → 219.096933, the 0.001143 difference being
the accelerated vault's simulated yield, returned with the principal.

### First run, no-yield vault, 22 November 2026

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

A Perennial `spend` used 260,000 to 317,000 gas and an escrow `settle`
244,000 to 253,000. At the 112.5 gwei the testnet asked on 22 November,
260,000 gas is about 0.029 QOR, which at the fUSD/QOR pool rate (about
0.081 fUSD per QOR) is more than the 0.002 fUSD call it settles; see
[ADR 001](docs/decisions/001-price-each-call-at-its-worst-case.md).

There is no hosted instance; the service is self-hosted. The PQC
precompiles and the KEM registry it relies on exist on the QoreChain
testnet, not on mainnet.

## Layout

| Path | What |
|---|---|
| [`service/`](service) | the HTTP service: price list, providers, payment gate, limits, retries, logs, metrics, local and testnet modes |
| [`agent/`](agent) | the reference agent: own keys, OpenAI SDK over PQ-402, pays from a Perennial position |
| [`test/`](test) | end to end: the agent against the local service, including the real entry points and `pnpm demo` |
| [`scripts/`](scripts) | `demo.ts`, the whole flow in one process; `brand.ts`, the cover and link preview |
| [`site/`](site) | the static demo page: the recorded run and how to point a client at an instance |
| [`docs/decisions/`](docs/decisions) | pricing, settlement, upstream payment, logging, limits |
| [`docs/threat-model.md`](docs/threat-model.md) | what is defended and what is not |

## Credits

- [PQ-402](https://github.com/raldblox/pq-402) (MIT): `@pq402/server`,
  `@pq402/client`, `@pq402/scheme-qorechain`, `@pq402/core`, the payment
  gate, paying client and chain adapters this service is built on.
- [x402](https://github.com/x402-foundation/x402) (Apache-2.0): `@x402/core`,
  the protocol PQ-402 extends.
- QoreChain kits (Apache-2.0): `@qorechain/sdk` (account derivation, EVM
  windows), `@qorechain/qoreseal` (ML-KEM-1024 keys), `@qorechain/evm`.
- [OpenAI Node SDK](https://github.com/openai/openai-node) (Apache-2.0),
  used unchanged by the agent. [viem](https://viem.sh) (MIT).
- How this repository was written: [AI_USAGE.md](AI_USAGE.md).

## License

[MIT](LICENSE)
