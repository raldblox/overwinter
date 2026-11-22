# How AI was used to build Overwinter

A plain record, kept so readers can weigh the code accordingly.

## Who did what

- **The owner** (GitHub `raldblox`) decided what Overwinter is (a self-hosted
  service, paid per call through PQ-402, funded from Perennial), set the
  constraints (no accounts or API keys for agents, post-quantum payments and
  sealing, what may and may not be logged, a spending ceiling for the
  testnet run), and owns every commit.
- **Claude** (Anthropic's Claude Opus 5.5, in Claude Code agent sessions)
  wrote the decision records, the code, the tests and the documentation in
  this repository, ran every command whose output is quoted here, and ran
  the testnet steps within the limits it was given. Commits carry a
  `Co-Authored-By: Claude` trailer.

## How the work was done

1. Read before writing: the PQ-402 specification, its published packages'
   type declarations and sources, Perennial's contract interface and
   deployment notes.
2. Decisions first: pricing, settlement timing, upstream payment, logging and
   limits were written as ADRs before any code, then implemented as written.
3. Small commits, each building and passing lint, type check and tests.
4. Claims checked by running them: test counts, the local round trip, the
   gas and balances in the README come from commands run on 22 November 2026.

## What running it found

- An interaction between PQ-402's payment gate and Perennial's per-position
  nonce: after a refused call, the agent could not pay again for up to two
  minutes. Found by a failing test and worked around in the service; the
  lasting fix belongs in PQ-402's gate.
- The OpenAI SDK reports any failure of its `fetch` as a connection error,
  hiding why a payment was refused. Found by a failing end-to-end test.
- On the testnet, one settlement's gas costs more than a 0.002 fUSD call
  earns. Measured and recorded in ADR 001.

## Limits of this record

AI-written code can be wrong in ways tests do not catch. The tests, the
threat model and the testnet transactions are the evidence offered; review
them rather than this file.
