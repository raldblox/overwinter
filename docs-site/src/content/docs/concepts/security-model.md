---
title: Keys and what they can do
description: Who holds which key, what each one can and cannot do, and what Overwinter does not protect.
---

## The keys

| Key | Held by | Can | Cannot |
|---|---|---|---|
| Agent's ML-DSA-87 key | the agent | sign a payment for one call, up to the price the agent accepts; spend its deposit or its budget position | move the owner's funds; change any limit |
| Agent's ML-KEM-1024 key | the agent | open answers sealed to it | anything else |
| Agent's ed25519 allowance key | the agent | credit the agent's own deposit from the owner's account, within the chain's spending rule | call any other contract; exceed the per-execution or daily limit; change the rule; outlive the expiry |
| Service's ML-DSA-87 key | the operator | sign receipts | move anyone's funds |
| Service's ML-KEM-1024 key | the operator | open prompts sealed to it | |
| Service's account key | the operator | send settlement transactions inside its scoped EVM window | settle a payment nobody signed |
| Upstream API key | the operator | call the model provider | |
| Owner's key | the person funding the agent | everything for the owner's account; link and revoke the agent's key | |

## What a thief gets

- **The agent's ML-DSA-87 key:** what is in its deposit or its budget position, within the
  budget's period limit. Keep the deposit small; the allowance refills it.
- **The agent's allowance key** (a classical key): at most the daily limit per day, only into
  the agent's own deposit, until the link expires (30 days at most) or the owner revokes it.
- **A recorded classical key, after quantum computers break it:** nothing. Payments need
  ML-DSA-87 signatures checked on chain, and recorded prompts and answers are sealed with
  ML-KEM-1024.

## What is protected

- Nobody can call the model without paying, forge a payment, or replay one for another request.
- Nobody on the wire can read a prompt or an answer, now or later.
- The service cannot claim it answered something else: the receipt binds the exact answer bytes.
- The service never charges more than the price the agent signed, and the agent refuses a price
  above its `maxPrice`.
- Logs and metrics hold payment facts and sizes, never prompts, answers, keys or payment headers.

## What is not

- **The model provider sees the plaintext.** The service opens the prompt to run the model; a
  hosted provider receives it in the clear. Only the local model keeps everything inside.
- **The operator's process sees the plaintext** while it runs the call. Sealing protects the
  wire, not the endpoint. An agent that cannot trust the operator runs its own service.
- **The service can withhold an answer after settling.** The transaction is public; nothing on
  chain forces delivery. An agent stops using such a service.
- **A restart forgets** kept answers and rate counters; a retry after a restart is a new call.

The full threat model is in the repository:
[`docs/threat-model.md`](https://github.com/raldblox/overwinter/blob/main/docs/threat-model.md).
