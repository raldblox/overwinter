---
title: Changelog
description: What changed in each release of @pq-apps/overwinter and @pq-apps/overwinter-agent.
---

The full changelog is in the repository:
[`CHANGELOG.md`](https://github.com/raldblox/overwinter/blob/main/CHANGELOG.md).

## 0.1.1, 23 November 2026

- `createPayingFetch` in `@pq-apps/overwinter-agent`: the paying `fetch` on its own, for the
  plain OpenAI SDK or any other client, with the last payment and the reason of the last refusal.
- The PQ-402 packages move together to 0.2.1, whose settler sizes a settlement's gas from an
  estimate.

## 0.1.0, 23 November 2026

The first release: the service, OpenAI-compatible and paid per call, sealed both ways; the
agent library and CLI; worst-case pricing; settlement before release; limits; idempotent
retries; logs without content; local and testnet modes; the agent's allowance under the chain's
spending rules.
