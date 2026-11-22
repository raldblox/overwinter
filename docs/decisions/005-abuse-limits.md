# 005. Abuse limits: cheap refusals first, one call in flight per payer

- Status: accepted
- Date: 2026-11-22

## Context

Every paid request costs the service work before it earns anything: a
payment header of about 9 KB to decode, chain reads (key status, position or
escrow balance), an ML-DSA-87 verification, an ML-KEM-1024 decapsulation,
and then the upstream call, which costs money. An attacker does not need
funds to cause the first part, and a funded agent can race its own payments
to cause the second part without paying for it (ADR 002: settlement can fail
after the model ran).

## Decision

Limits, in the order a request meets them:

| Limit | Default | Response | Charged |
|---|---|---|---|
| Request body size | 256 KiB | `413` | no |
| Requests per client address | 120 per minute | `429` | no |
| Paid requests running at once, whole service | 16 | `503` with `Retry-After` | no |
| Paid calls in flight per payer | 1 | `429` | no |
| Prompt size by the byte bound (ADR 001) | per model, `maxInputTokens` | `400` | no |
| Messages per request | 64 | `400` | no |
| `max_tokens` | lowered to the model's `maxOutputTokens` | served | quote |
| `stream: true` | not supported | `400` | no |
| Upstream time | 60 s | `504` | no |

- The per-address limit and the service-wide concurrency limit run before
  the payment is examined, so floods of junk are refused without chain reads
  or signature checks. The client address is the socket's peer address;
  `TRUST_PROXY=1` makes the service use the first `X-Forwarded-For` entry
  instead, only behind a proxy the operator controls.
- The per-payer limit runs after verification (the payer is not known
  before) and before the upstream call. With one call in flight per payer,
  an agent cannot spend the same buffer twice in parallel and leave the
  service paying for the model on the call whose settlement then fails. For
  `pq-perennial` the position's nonce already serialises payments; the limit
  also covers `pq-erc20`, whose nonces are random.
- The upstream timeout is shorter than the payment's validity window
  (120 s), so a call that completes can still be settled.

All values are environment variables (`.env.example` lists them).

## Consequences

- One agent, one call at a time. An agent that wants parallelism uses
  several positions or accounts, each funded separately; the on-chain limit
  of each still holds.
- The counters are per process and in memory. Several replicas each apply
  the limits on their own; a shared store is future work.
- A refusal never costs the agent money: none of them settles.
