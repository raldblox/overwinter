# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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
- A recorded testnet run: three paid calls settled as Perennial `spend`s
  (hashes in the README).

### Fixed

- A call refused after its payment was verified no longer blocks the
  agent's next payment from the same position for up to two minutes.
