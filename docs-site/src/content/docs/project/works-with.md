---
title: Works with
description: The separate projects Overwinter builds on or can pay from.
---

Overwinter is complete on its own: an agent pays from an fUSD deposit, and nothing else is
needed. Two separate projects appear in it.

## The payment and sealing protocol: PQ-402

The way a call is paid and sealed is **PQ-402**, a separate project that extends the x402 HTTP
payment standard with ML-DSA-87 signed payments, ML-KEM-1024 sealing and signed receipts, on
QoreChain. Overwinter uses its published packages unchanged: `@pq402/server` for the payment
gate, `@pq402/client` for the paying fetch, `@pq402/scheme-qorechain` for the chain.
<https://github.com/raldblox/pq-402>

## An on-chain agent budget: Perennial

The second way to pay is from a position in an on-chain budget vault: an owner deposits once,
and the vault lets the agent spend at most a set amount, each call being one signed spend. The
vault used on the testnet is **Perennial**, a separate project: a budget an agent spends and
nobody can steal. <https://github.com/raldblox/perennial>
