# 002. Settle before releasing the answer; retries are free, refunds do not exist

- Status: accepted
- Date: 2026-11-22

## Context

Who carries the risk depends on when the payment is settled relative to the
model call:

1. **Settle, then run the model.** The agent carries the risk: if the
   upstream fails after the money moved, the agent paid for nothing and
   needs a refund.
2. **Run the model, settle, then release the answer.** The service carries
   the risk: if settlement fails, it has paid the upstream and is not paid.
   The agent never pays for an answer it does not receive.
3. **Release the answer, then settle.** The service carries all the risk and
   an agent can walk away with answers it never pays for.

`PaymentGate` from `@pq402/server` implements option 2: it verifies the
payment (signature against the payer's on-chain key, nonce, funds, request
hash), opens the sealed request, runs the handler, seals the answer to the
payer's registered ML-KEM-1024 key, settles on chain, signs a receipt and
only then returns the sealed answer. A handler result of `400` or above is
returned without settling.

## Decision

**Option 2, exactly as the gate does it.**

- *Verified, not yet settled:* the payment has been checked against the
  chain (key, signature, nonce, balance or position buffer) before any
  upstream cost is incurred. Requests that fail verification never reach the
  model.
- *Upstream failure, timeout, refused input:* the handler returns `4xx` or
  `5xx`; nothing is settled and nothing is charged. The signed payment is
  discarded: the agent signs a new one to try again.
- *Settlement fails after the model ran* (the position was drained by
  another spend between verification and settlement, the payment expired, the
  chain is unreachable): the agent gets a `402` with the settlement error and
  no answer. The service has paid the upstream for that call. The loss is
  bounded by one call's worst case (ADR 001) and is counted in
  `overwinter_settlement_failures_total`.
- *Settled:* the agent receives the sealed answer, the transaction hash and
  a receipt signed by the service's ML-DSA-87 key that binds the request,
  the exact response bytes and the transaction.

**Retries with the same payment are idempotent.** A paid response is held,
sealed, for as long as its payment could still be presented (the payment's
validity window, at most `maxTimeoutSeconds`, 120 s by default, plus a
minute). A request carrying the same `PAYMENT-SIGNATURE` header and the same
method, target and body gets the same response again, byte for byte, without
running the model or settling a second time. A retry that arrives while the
first attempt is still running waits for it. So an agent whose connection
dropped after it had paid simply sends the identical request again.

Holding the sealed response gives nothing away: only the payer's ML-KEM-1024
secret key opens it, and it is returned only to a request that carries the
payer's own signed payment for that exact request.

**No refunds.** A settled call is final. There is nothing to refund on the
failure paths, because nothing is settled on them, and on the success path
the price was fixed and known before the agent signed (ADR 001). A refund
would be a second on-chain transfer whose gas, on the testnet today, costs
more than a whole call.

## Consequences

- The PQ-402 client needs no change: retrying is resending the request it
  already built. The reference agent retries a dropped paid request twice
  with the same header.
- The service must keep its settlement path healthy: an unreachable chain
  turns into model calls it is not paid for. Chain reads happen during
  verification, so an unreachable chain usually fails the request before the
  model runs.
- The held responses live in memory only and are lost on restart; a retry
  after a restart is refused as a replay (the payment's nonce is spent on
  chain) and the agent pays again for a new answer. Recorded in the threat
  model.
