# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.1] - 2026-11-23

### Added

- `createPayingFetch` in `@pq-apps/overwinter-agent`: the paying `fetch` on
  its own, for the plain OpenAI SDK or any other client, with the last
  payment and the reason of the last refusal.

### Changed

- PQ-402 packages (`@pq402/core`, `@pq402/scheme-qorechain`, `@pq402/server`,
  `@pq402/client`) moved together to 0.2.1, whose settler sizes the gas of a
  settlement from an estimate instead of a fixed limit.

## [0.1.0] - 2026-11-23

### Added

- Decisions on pricing, settlement timing, paying upstream providers,
  logging and abuse limits (`docs/decisions/`).
- The service: OpenAI-compatible `POST /v1/chat/completions` and
  `/m/<model>/v1/chat/completions`, paid per call through PQ-402 from a
  Perennial position (`pq-perennial`) or the escrow (`pq-erc20`), prompts and
  answers sealed with ML-KEM-1024; `GET /v1/models` with prices,
  `GET /health`, `GET /metrics`; JSON logs without content.
- A price list with worst-case per-call quotes from per-token rates.
- Providers: any OpenAI-compatible upstream, and a deterministic local model.
- Limits: body size, per address, service-wide concurrency, one call per
  payer, prompt size, output cap, upstream timeout.
- Idempotent retries of paid calls.
- Local mode on an in-memory chain, and testnet mode; operator steps for the
  testnet (`service/scripts/testnet.ts`); a container image.
- The reference agent: its own keys, the OpenAI SDK over PQ-402's paying
  fetch, paying from a Perennial position.
- Tests: pricing, providers, the service, limits, retries, logs and metrics,
  and the agent against the service end to end.
- Recorded testnet runs (hashes in the README): three calls paid as Perennial
  `spend`s from the no-yield vault; then six calls, three from a position in
  the accelerated demo vault and three from fUSD in PQ-402's escrow, each
  with the operator's view of the settlement read back from the chain.
- `pnpm demo`, the whole flow in one process; `docs/quickstart.md`.
- A static demo page (`site/`) and `pnpm brand` for the cover, link preview
  and favicon.

- The agent's allowance: a key linked to the owner's account under the
  chain's spending rules, which can only credit the agent's escrow balance
  (ADR 006), with its testnet steps; run on the testnet: the agent's own
  account registered, the key linked, one top-up executed, one above the
  rule refused by the chain, two calls paid by the agent.
- Publish-ready packages `@pq-apps/overwinter` and
  `@pq-apps/overwinter-agent` (not published).

### Fixed

- The local chain's clock now follows wall time: a local service that had run
  for more than 30 s refused every fUSD payment as not yet valid.

- A call refused after its payment was verified no longer blocks the
  agent's next payment from the same position for up to two minutes.
