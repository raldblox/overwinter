# 001. Price each call at its worst case, before the model runs

- Status: accepted
- Date: 2026-11-22

## Context

Overwinter sells model calls through PQ-402. A PQ-402 server answers an
unpaid request with `402 Payment Required` and a price, and the client signs
a payment for exactly that amount before it sends the request again. Three
facts shape the pricing:

1. **The price is fixed before the server sees the request.** The paying
   client first sends a body-less probe (`PQ402-Probe: 1`) so that a
   plaintext prompt never leaves it before it knows whether the server seals.
   The `402` is the answer to that probe, so the price cannot depend on the
   prompt, the chosen model in the body, or `max_tokens`.
2. **The request body is sealed.** The prompt is encrypted to the service's
   ML-KEM-1024 key and only opened after the payment has been verified.
3. **Upstream providers bill per token.** Input tokens are known only once
   the prompt is read; output tokens only once the model has finished.

A metered model (charge what the call actually cost) needs either a second
payment after the answer or a refund of the difference. A second payment
means the agent is asked for money after it has its answer; a refund is an
on-chain transfer that, on the testnet today, costs more in gas than the
difference it returns (see "Costs" below).

## Decision

**Every call has one price, quoted per model, computed from the model's
per-token rates at the call's largest allowed size.**

For each model the price list holds:

| Field | Meaning |
|---|---|
| `inputPerMTok`, `outputPerMTok` | what the upstream charges, in atomic fUSD (6 decimals) per million tokens |
| `maxInputTokens` | the largest prompt accepted, counted conservatively (below) |
| `maxOutputTokens` | the `max_tokens` the service sends upstream, whatever the client asked for above it |
| `marginBps` | margin over the upstream cost, in basis points |
| `settlementFee` | atomic fUSD added per call for the settlement transaction's gas |
| `roundTo` | the quote is rounded up to a multiple of this |

```
upstream  = ceil((maxInputTokens × inputPerMTok + maxOutputTokens × outputPerMTok) / 1,000,000)
quote     = roundUp(ceil(upstream × (10,000 + marginBps) / 10,000) + settlementFee, roundTo)
```

All arithmetic is integer (`bigint`) and always rounds up, so a quote never
undercounts a cost the list describes.

**One route per model.** Because the price must be known from the URL alone,
each model has its own OpenAI-compatible base path,
`/m/<model>/v1/chat/completions`, with its own price. `/v1/chat/completions`
serves the default model. The `model` field in the body must name the
route's model (or be omitted); a mismatch is refused with `400` before any
work, and nothing is charged.

**The service makes the worst case true.**

- *Input.* Byte-level BPE tokenizers emit at most one token per byte, so the
  UTF-8 byte length of the messages, plus a fixed allowance per message for
  the chat template, is an upper bound on input tokens. A prompt over
  `maxInputTokens` by that count is refused with `400`, uncharged.
- *Output.* The service always sends `max_tokens = min(requested,
  maxOutputTokens)` upstream. A client's larger value is lowered, not
  refused.

**If the answer costs more than the quote anyway** (a provider that
ignores `max_tokens`, or a tokenizer that breaks the byte bound), the agent
still pays only the quote. The service takes the loss, counts it in the
`overwinter_cost_overruns_total` metric and logs the call's token counts so
the operator can correct the price list. The agent's price never changes
after it has signed.

**If the answer costs less,** which is almost always, the difference is not
refunded. It is the price of a fixed quote. Every completion reports what
the call actually used (`usage`) and what the service estimates it paid
upstream (`overwinter.upstreamCost`), so an agent can see the margin.

## Costs, as measured on 22 November 2026

- Gas price on the testnet EVM: 112.5 gwei (`eth_gasPrice`).
- A PQ-402 settlement uses about 253,000 gas (the escrow's `settle`, measured
  in the PQ-402 repository). A Perennial `spend` runs the same ML-DSA-87 check
  plus a harvest; we assume the same order until it is measured here.
- That is about 0.028 QOR per call. At the fUSD/QOR pool rate seen on
  16 November (1 QOR for 0.081 fUSD), about **0.0023 fUSD of gas per call**.

So, at today's testnet gas price, the gas to settle a call costs more than
the 0.002 fUSD the default model charges. On the testnet QOR comes from the
faucet and this is tolerable; a paid deployment must set `settlementFee` from
its own measured gas, or settle in batches (not available in PQ-402 today).

## Consequences

- An agent knows the exact price before it signs and can enforce its own
  per-call ceiling (`maxAmount` in the PQ-402 client).
- Short prompts overpay relative to a metered price. Agents that want a
  smaller quote use a model entry with smaller caps; the operator can list
  the same upstream model twice with different `maxInputTokens` /
  `maxOutputTokens`.
- No streaming: the answer is sealed as one envelope and settled before it
  is released (ADR 002). `stream: true` is refused with `400`.
