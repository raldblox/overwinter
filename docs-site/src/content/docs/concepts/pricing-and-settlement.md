---
title: Pricing and settlement
description: Why each call has one fixed price, when it is settled, and why there are no refunds.
---

## One price per call, fixed before the model runs

The agent signs a payment for an exact amount before it sends its prompt, and the prompt is
sealed, so the service cannot price by what the prompt contains. Each model therefore has its
own base path and one price per call:

```text
upstream = (largest prompt × input rate + most output × output rate)   rounded up
price    = upstream × (1 + margin) + settlement fee                    rounded up
```

The service makes that worst case true: a prompt over the model's limit is refused before any
work (counted as one token per UTF-8 byte, an upper bound for byte-level tokenizers), and
`max_tokens` is lowered to the model's cap. If a provider still bills more, the agent still
pays only the quote; the service counts it in `overwinter_cost_overruns_total`.

Short calls pay more than a metered price would. That is the cost of a price the agent can see
and cap (`maxPrice`) before it signs. An operator can list the same model twice with smaller
and larger limits, at two prices.

## Settled before the answer is released

1. The payment is **checked** against the chain before any model cost is spent.
2. The model **runs**; the answer is **sealed**.
3. The payment is **settled** on chain.
4. Only then is the answer **released**.

| What happens | The agent pays | The service |
|---|---|---|
| The request is refused (bad body, limit, wrong model) | nothing | spent nothing |
| The model fails or times out | nothing | may have paid the provider |
| Settlement fails after the model ran | nothing, and gets no answer | paid the provider, was not paid |
| Settled | the quoted price | releases the answer and a signed receipt |

## Retries

A paid answer is kept, sealed, for the payment's validity plus a minute. A request identical to
a paid one (same payment header, method, path and body) gets the same sealed answer again,
without running the model or settling twice. So an agent whose connection dropped after it
paid simply sends the same request again; the paying fetch does that for you.

## No refunds

Nothing is settled on the failure paths, so there is nothing to refund there. On the success
path the price was fixed and known before the agent signed. A refund would be a second
transaction whose gas, on the testnet today, costs more than a call.

## Gas

A settlement used 244,000 to 317,000 gas in the recorded runs. At the 112.5 gwei the testnet
asked on 22 November 2026 that is about 0.029 QOR, worth more than a 0.002 fUSD call at the
fUSD/QOR pool rate then (about 0.081 fUSD per QOR). The price list carries a
`settlementFee` for this; set it from your own measured gas.
