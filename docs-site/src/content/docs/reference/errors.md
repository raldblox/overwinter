---
title: Errors
description: Every error the service returns and the agent reports, what it means, whether you were charged, and how to fix it.
---

**A refused or failed call is never charged.** Nothing is settled unless the service returns
`200` with the sealed answer (see [Pricing and settlement](/concepts/pricing-and-settlement/)).

## Request errors from the service

Returned as JSON in the shape OpenAI clients parse: `{"error": {"message", "type", "code"}}`.

| HTTP | `code` | What it means | Fix |
|---|---|---|---|
| 400 | `invalid_request` | The body is not a JSON chat request, a message has a role other than `system`, `developer`, `user` or `assistant`, or a field is out of range. | Send `{"messages": [{"role": "user", "content": "…"}]}`. |
| 400 | `unsupported` | `stream: true`, `n` above 1, `tools`, or non-text content. | Drop those fields: each answer is sealed and settled whole. |
| 400 | `too_many_messages` | More messages than `MAX_MESSAGES` (default 64). | Send fewer messages. |
| 400 | `model_mismatch` | The body names a model other than the one this path sells. | Send it to `/m/<model>/v1/chat/completions`, or omit `model`. |
| 400 | `context_length_exceeded` | The prompt is longer than the model's `maxInputTokens`, counted as one token per UTF-8 byte. | Shorten the prompt or use a model with a larger limit. |
| 404 | `not_found` | No such route. | See the [HTTP API](/reference/http-api/). |
| 413 | `body_too_large` | The body is larger than `MAX_BODY_BYTES` (default 256 KiB). | Send a smaller request. |
| 429 | `rate_limited` | Too many requests from your address in one minute (`RATE_LIMIT_PER_MINUTE`). | Wait for the `Retry-After` seconds. |
| 429 | `payer_busy` | This payer already has a paid call in flight. | Wait for it to finish; one call at a time per payer. |
| 503 | `service_busy` | The service is running `MAX_CONCURRENT_PAID` paid calls. | Retry after `Retry-After`. |
| 502 | `upstream_unreachable`, `upstream_status_<n>`, `upstream_malformed`, `upstream_failed` | The model provider failed. Its error body is never forwarded, since it can quote the prompt. | Retry; operators check the provider. |
| 504 | `upstream_timeout` | The model did not answer within `UPSTREAM_TIMEOUT_MS`. | Retry, or ask for a shorter answer. |
| 500 | `internal` | An unexpected failure. | Report it with the time of the call. |

## Payment errors

A refused payment comes back as `402` with the reason in the `PAYMENT-REQUIRED` header's
`error` field (or `PAYMENT-RESPONSE`'s `errorReason` after a failed settlement). The agent
library throws a `Pq402Error` whose message includes the code; the
[paying fetch](/guides/openai-sdk/#when-a-payment-is-refused) keeps it in `lastRefusal()`.
The client also refuses before signing when it already knows the payment would fail.

| Code | What it means | Fix |
|---|---|---|
| `insufficient_funds` | The deposit, or the budget position's buffer and principal, cannot cover the price. | Top up the deposit or the position. |
| `invalid_pq402_budget_exceeded` | The budget position's allowance for the current period is used up. | Wait for the next period. |
| `invalid_pq402_key` | The payer has no ML-DSA-87 key with proven possession on chain, or is not the position's beneficiary. | [Register the agent's keys](/guides/agent-keys/). |
| `invalid_pq402_signature` | The signature does not match the payer's registered key. | Sign with the key that is registered. |
| `invalid_pq402_sealing` | The sealed body could not be opened, or the payer has no ML-KEM-1024 key in the registry. | Register the agent's ML-KEM-1024 key. |
| `invalid_pq402_request_hash` | The request the service received is not the one the payment was signed for. | Send the bytes you signed; a proxy must not rewrite the body or path. |
| `invalid_pq402_replay` | This payment was already presented. | Sign a new payment; an identical retry of a settled call is answered from memory instead. |
| `invalid_pq402_nonce_used` | The payment's nonce is spent, or another action on the position came first. | Sign again with a fresh nonce. |
| `invalid_pq402_expired` | The payment's validity (120 s) ran out before it could settle. | Pay again. |
| `invalid_pq402_not_yet_valid` | The payment is dated in the future for the chain. | Check the agent's clock. |
| `invalid_pq402_chain_unavailable` | The service could not read the chain, so it refused rather than trusted the payment. | Retry; the operator checks `/health`. |
| `invalid_pq402_payload`, `invalid_pq402_version`, `invalid_pq402_requirements_mismatch`, `invalid_scheme`, `invalid_network` | The payment is malformed or for terms the service did not offer. | Use `@pq-apps/overwinter-agent` or `@pq402/client`. |
| `invalid_transaction_state` | The settlement transaction failed after the model ran. You were not charged and got no answer. | Retry. |

## Errors from the agent library before any payment

| Message | Meaning |
|---|---|
| `price <n> exceeds the limit <m>` | The service asks more than your `maxPrice`. Nothing was signed. |
| `the server offers no PQ-402 payment this client can make` | The `402` lists no scheme the agent supports. |
| `the gateway has no proven ML-DSA-87 key on chain` | The receipt cannot be checked, so the answer is not opened. |
| `sealing is for chain <id>` | The service seals for a different QoreChain network. |
| `the service answered without a payment` | A non-paid route answered; check the base URL. |

## Spending-rule errors from the chain

Returned by the chain for the agent's [allowance key](/guides/spending-rules/), in the
`abstractaccount_execution_failed` event of a code-0 transaction:

| Reason | Fix |
|---|---|
| `per-tx limit … exceeded (attempted …): spending limit exceeded`, or the daily limit | Top up less, or wait for the next UTC day. |
| permission denied | The call is not on the rule's allowed list; only `depositFor` on the escrow is. |
| expired | The link expired; the owner links the key again. |
