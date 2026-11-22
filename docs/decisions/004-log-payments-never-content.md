# 004. Log payments and sizes, never prompts, answers or keys

- Status: accepted
- Date: 2026-11-22

## Context

The prompt travels sealed to the service's ML-KEM-1024 key and the answer
travels sealed to the agent's. Sealing protects the content on the wire;
after the service opens the request it holds the plaintext in memory, and
whatever it writes to logs, metrics or disk is outside that protection.
The operator still needs enough to bill, debug and spot abuse.

## Decision

**Logged** (one JSON line per request on stdout):

- a random request id, timestamp, method, route, HTTP status, latency;
- the model id and the upstream provider id;
- token counts reported by the provider (`promptTokens`, `completionTokens`),
  the service's byte-bound estimate of input tokens, and the estimated
  upstream cost;
- for paid calls: the payer's address, the scheme (`pq-perennial` or
  `pq-erc20`), the amount, the settlement transaction hash, or the refusal
  reason code. All of these are public on chain anyway;
- refusals by the abuse limits (ADR 005), with the limit that fired.

**Never stored or logged, anywhere:**

- prompt text, message contents, system prompts, completion text, or any
  part of a request or response body, opened or sealed;
- the `PAYMENT-SIGNATURE` header or the signature it carries;
- the upstream API key, the gateway's mnemonic, ML-DSA-87 or ML-KEM-1024
  secret keys;
- client IP addresses (the per-address rate limit keeps them in memory only,
  for the length of its window).

**Held in memory, briefly:** the sealed response of each settled call, for
idempotent retries (ADR 002), at most `maxTimeoutSeconds` plus 60 s. It is
encrypted to the payer and never written to disk or logs.

Errors are logged by class and code, not by message, when the message could
quote input (an upstream error body can echo the prompt, so it is reduced to
its HTTP status).

## Consequences

- An operator cannot answer "what did agent X ask?" from Overwinter's own
  records, and neither can anyone who obtains them.
- The upstream provider still sees the plaintext prompt and answer: that is
  how inference works. Its retention policy is the operator's choice of
  provider; the README says so. Only the local model keeps everything inside
  the service.
- `/metrics` exposes counters and sums only, no labels with payer
  addresses, so it can be scraped by shared monitoring without leaking who
  pays.
