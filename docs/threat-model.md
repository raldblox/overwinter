# Threat model

What Overwinter defends, against whom, and what it leaves to others. The
payment and sealing protocol itself is PQ-402's; its threat model is
[`pq-402/docs/threat-model.md`](https://github.com/raldblox/pq-402/blob/main/docs/threat-model.md).
This document covers the service built on it.

## Parties and assets

| Party | Holds | Wants to protect |
|---|---|---|
| Agent | its ML-DSA-87 and ML-KEM-1024 keys; beneficiary of a Perennial position | its budget; its prompts and answers |
| Owner of the position | the owner key (offline) | the position's principal; the power to stop the agent |
| Operator | the gateway account (keys and QOR for gas), the upstream API key | revenue; the upstream key; not paying for calls it is not paid for |
| Upstream provider | the model | being paid by the operator |

## Defended

| Threat | Defence | Where |
|---|---|---|
| Someone calls the model without paying | Every chat route is behind the PQ-402 gate; the answer is released only after settlement | `PaymentGate`, ADR 002 |
| A payment is forged with a stolen classical key | Payments are ML-DSA-87 signatures, verified against the payer's key from `pqcKeyStatus` (possession proven) and again on chain by the vault | PQ-402 |
| A payment is replayed, or reused for another request | Payment bound to `hash(method, target, sealed body)`; nonce per position; the gate's replay cache | PQ-402, `releaseUnsettled` |
| An observer reads prompts or answers, now or after Q-Day | Prompt sealed to the service's ML-KEM-1024 key, answer to the agent's; both keys read from the chain's registry, not from headers | PQ-402 sealing |
| The service lies about what it answered or was paid | Signed receipt binding request hash, response bytes and settlement transaction, verified by the agent against the service's on-chain key | PQ-402 receipt |
| The service overcharges | The agent signs a fixed amount it saw before signing, refuses any price above its own `maxPrice`; the vault caps what the position can spend | agent, Perennial |
| A compromised agent key drains the owner | The agent key can only `spend` within the position's buffer or budget; the principal and the owner's close need the owner's key | Perennial |
| An agent races its own funds so the service runs the model and then fails to settle | One paid call in flight per payer; position nonce serialises `pq-perennial` | ADR 005 |
| Flooding with junk payments to burn chain reads and signature checks | Body size cap, per-address rate limit and service-wide concurrency cap run before the payment is decoded | ADR 005 |
| A dropped connection makes the agent pay twice | Identical retry of a paid request returns the kept sealed answer | ADR 002 |
| A refused call locks the agent's position | Unsettled replay keys are released, so the next payment with the same nonce is accepted | `service/src/app.ts` |
| Logs or metrics leak content | Only payment facts and sizes are logged; metrics carry no payer labels; upstream error bodies are dropped | ADR 004 |
| A stolen allowance key empties the owner's account | The chain's spending rule: fUSD only, capped per execution and per UTC day, only the escrow's `depositFor`, until an expiry; the owner revokes the key at once; the escrow allowance is a further ceiling | ADR 006 |
| The allowance key calls something else with the owner's funds | `allowed_evm_calls` lists one target and selector; the key has only the `evm` permission and cannot manage keys | ADR 006 |
| The upstream key leaks | Read from the environment only, sent only to the configured upstream, never logged; `.env` is git-ignored | ADR 003 |

## Not defended, or only partly

- **The upstream sees plaintext.** The service opens the prompt to run the
  model; an upstream provider receives it in the clear and keeps it as its
  own policy says. Only the local model keeps everything inside the service.
- **The operator sees plaintext.** The service process holds each opened
  prompt and answer in memory while it runs. Sealing protects the wire, not
  the endpoint. An agent that cannot trust the operator must run its own.
- **The service can run the model and then not settle.** If settlement fails
  after the model ran (position drained elsewhere, chain unreachable,
  payment expired), the operator has paid the upstream for nothing. The loss
  is bounded by one call's worst case and counted in
  `overwinter_settlement_failures_total`.
- **The service can withhold an answer after settling.** The agent then holds
  a settled payment and no answer; the transaction is public, the receipt is
  not. Nothing on chain forces delivery. An agent stops using such a service.
- **Restart forgets.** Replay keys, kept responses and rate-limit counters
  live in memory. After a restart, a retry of a paid call is refused (its
  nonce is spent on chain) and the agent pays again for a new answer.
- **Several replicas do not share limits.** Each process applies its own; a
  shared store is future work.
- **Local mode trusts the service.** In local mode the agent reads the
  service's keys and its own position from the service's in-memory chain.
  That proves the protocol, not the chain; the testnet reads everything from
  QoreChain.
- **Gas versus price.** On the testnet today one settlement costs more in QOR
  than a 0.002 fUSD call earns (ADR 001). An operator who does not price gas
  in loses money on every call.
- **The allowance key is classical.** It is an ed25519 key: a future quantum
  attacker who recovers it can move at most the daily limit into the agent's
  escrow balance per day until the link expires (at most 30 days) or is
  revoked. Payments themselves stay ML-DSA-87 signed. On the testnet the
  chain refused a top-up above the per-execution limit (README).
- **PQ-402 version pin.** The fix that releases unsettled replay keys reaches
  into `@pq402/server` 0.2.0's gate; a test fails if a dependency update
  breaks it.
