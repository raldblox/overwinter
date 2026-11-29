---
title: Configuration
description: Every environment variable the service and the agent CLI read.
---

The service reads its configuration from the environment once, at start. It refuses to start
on a malformed value rather than guess.

## Service (`npx @pq-apps/overwinter`)

| Variable | Default | Meaning |
|---|---|---|
| `OVERWINTER_MODE` | `local` | `local`: in-memory chain, no funds. `testnet`: QoreChain testnet. |
| `HOST` | `127.0.0.1` | Address to listen on; `0.0.0.0` for all interfaces (the container sets it). |
| `PORT` | `4020` | Port to listen on. |
| `OVERWINTER_PRICES` | built-in list | Path to a [price list](/guides/run-the-service/#set-your-prices) in JSON. |
| `UPSTREAM_BASE_URL` | none | An OpenAI-compatible API, for example `https://api.openai.com/v1`. Without it only the local model is sold. |
| `UPSTREAM_API_KEY` | none | Sent as `Authorization: Bearer` to the upstream only. Never logged. |
| `UPSTREAM_MAX_TOKENS_FIELD` | `max_tokens` | `max_completion_tokens` for upstreams that want it. |
| `UPSTREAM_TIMEOUT_MS` | `60000` | Upstream time limit, 1,000 to 100,000 ms; must be shorter than a payment's 120 s validity. |
| `MAX_BODY_BYTES` | `262144` | Largest request body. |
| `MAX_MESSAGES` | `64` | Most messages in one request. |
| `RATE_LIMIT_PER_MINUTE` | `120` | Requests per client address per minute. |
| `MAX_CONCURRENT_PAID` | `16` | Paid calls running at once across the service. |
| `TRUST_PROXY` | `0` | `1` takes the client address from `X-Forwarded-For`. Only behind a proxy you control. |

### Testnet mode only

| Variable | Default | Meaning |
|---|---|---|
| `GATEWAY_MNEMONIC` | required | The service account's phrase. Its ML-DSA-87 and ML-KEM-1024 keys must be registered. |
| `ESCROW_ADDRESS` | none | Accept payments from fUSD deposits in this escrow. |
| `PERENNIAL_VAULT` | none | Accept payments from positions of this budget vault. At least one of the two is required. |
| `MAX_FEE_GWEI` | `250` | Fee cap of each settlement transaction. |
| `PRIORITY_FEE_GWEI` | `1` | Priority fee of each settlement transaction. |

## Agent CLI (`npx @pq-apps/overwinter-agent`)

| Variable | Default | Meaning |
|---|---|---|
| `OVERWINTER_URL` | `http://127.0.0.1:4020` | The service. |
| `AGENT_MNEMONIC` | none | The agent's phrase. Empty against a local service: a fresh key each run. |
| `AGENT_POSITION` | none | Testnet: the budget position the agent pays from. Required against a testnet service. |
| `AGENT_MAX_PRICE` | `5000` | Never pay more than this per call, atomic fUSD. |
| `AGENT_MODEL` | `overwinter-local` | The model to buy. |

Keep phrases and keys in a git-ignored `.env` file. The repository's `.env.example` lists all
of the variables above.
