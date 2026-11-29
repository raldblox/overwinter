---
title: Command line
description: The two commands the packages install, overwinter and overwinter-agent.
---

## `overwinter`

```sh
npx @pq-apps/overwinter
```

Starts the service. It takes no arguments; it reads its [configuration](/reference/configuration/)
from the environment. It logs one JSON line when it is listening, one per chat call, and stops
cleanly on `SIGINT` or `SIGTERM`.

In local mode it also serves a few free routes under `/local-chain/` that stand in for what an
agent does on the real chain: register its keys (with a proof of possession), have a budget
position opened, and deposit fUSD. They do not exist in testnet mode.

## `overwinter-agent`

```sh
npx @pq-apps/overwinter-agent "first question" "second question"
```

A reference agent: it asks each question in turn, pays for each answer and prints what it
paid. With no question it asks a default one.

- Against a **local** service (it detects `/local-chain/`), it makes a fresh key pair,
  registers it, has a budget position with 0.01 fUSD opened, and pays from it.
- Against a **testnet** service, it uses `AGENT_MNEMONIC` and pays from the budget position
  `AGENT_POSITION`. To pay from an fUSD deposit instead, use
  [`createAgent`](/guides/ways-to-pay/) without a `positionId`.

For each answer it prints the text, the amount and scheme, the settlement transaction, whether
the prompt was sealed, who signed the receipt, the token counts, and what the position can
still spend. It exits non-zero with the reason when a payment is refused.

## From the repository

A clone has the same commands as `pnpm service` and `pnpm agent`, and `pnpm demo`, which runs
the service, an agent, one payment from a budget and one from a deposit, in one process.
