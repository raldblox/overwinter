---
title: Security
description: What Overwinter defends, what it does not, and how to report a vulnerability.
---

## Summary

- Payments are ML-DSA-87 signatures checked on chain against the payer's registered key; a
  stolen classical key cannot pay.
- Prompts and answers are sealed with ML-KEM-1024 to keys from the chain's registry; recording
  the traffic today reveals nothing later.
- Each payment is bound to one request and can be used once; a replay or a changed body is
  refused.
- The agent's own keys are limited: by its deposit or budget, and its allowance key by a
  spending rule the chain enforces.
- Logs never hold prompts, answers, payment headers or keys.
- The model provider and the operator's process see plaintext; see
  [Keys and what they can do](/concepts/security-model/).

The full threat model, with every defence and every known gap:
[`docs/threat-model.md`](https://github.com/raldblox/overwinter/blob/main/docs/threat-model.md).
The design decisions behind it:
[`docs/decisions/`](https://github.com/raldblox/overwinter/tree/main/docs/decisions).

## Reporting a vulnerability

Report it privately through GitHub's security advisories for the repository:
<https://github.com/raldblox/overwinter/security/advisories/new>. Please do not open a public
issue for a vulnerability. Include the version, what you did, and what happened.

## Scope

The service (`@pq-apps/overwinter`), the agent library (`@pq-apps/overwinter-agent`), and the
scripts in the repository. The payment and sealing protocol is PQ-402's; report issues in it to
[PQ-402](https://github.com/raldblox/pq-402).
