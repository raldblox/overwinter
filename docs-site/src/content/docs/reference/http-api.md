---
title: HTTP API
description: The service's endpoints, which are paid, and the headers of a paid call.
---

| Method and path | Paid | What it does |
|---|---|---|
| `POST /v1/chat/completions` | yes | A chat completion from the default model. |
| `POST /m/<model>/v1/chat/completions` | yes | A chat completion from `<model>`, at its price. Point an OpenAI client's `baseURL` at `/m/<model>/v1`. |
| `GET /v1/models`, `GET /m/<model>/v1/models` | no | The models on sale, each with its price per call, limits, token rates and base path. |
| `GET /health` | no | `200` when the chain can be read, `503` otherwise. |
| `GET /metrics` | no | Prometheus counters. See [Observe settlements](/guides/observe/). |

## A paid call

The request and response bodies are the OpenAI chat completions format. A paid call adds the
x402 payment headers, extended for post-quantum keys:

| Header | Direction | Content |
|---|---|---|
| `PQ402-Probe: 1` | agent → service | On the first, body-less attempt: ask for the price without sending a prompt. |
| `PAYMENT-REQUIRED` | service → agent | With `402`: the price, the ways to pay, and the service's account for sealing (base64 JSON). |
| `PAYMENT-SIGNATURE` | agent → service | The ML-DSA-87 signed payment, bound to the method, path and sealed body. About 9.4 KB. |
| `Content-Type: application/vnd.pq402.sealed` | both | The body is sealed with ML-KEM-1024; the original type is in `PQ402-Content-Type`. |
| `PAYMENT-RESPONSE` | service → agent | With `200`: the settlement transaction and the receipt signed with the service's ML-DSA-87 key. |

The agent library does all of this. Behind a reverse proxy, allow request headers of at least
16 KB.

## `GET /v1/models`

From a local service with the built-in price list:

```json
{
  "object": "list",
  "data": [
    {
      "id": "overwinter-local",
      "object": "model",
      "created": 0,
      "owned_by": "overwinter",
      "overwinter": {
        "default": true,
        "baseUrl": "/m/overwinter-local/v1",
        "price": "2000",
        "priceFusd": "0.002",
        "asset": "0x97143B771D34ddb9130b807b135Ae675A5a963CA",
        "network": "eip155:9800",
        "maxInputTokens": 4096,
        "maxOutputTokens": 512,
        "inputPerMTok": "150000",
        "outputPerMTok": "600000",
        "description": "Deterministic local model for tests and demonstrations; no upstream, no LLM."
      }
    }
  ]
}
```

## The completion

The usual `chat.completion`, with one extra field the OpenAI SDK ignores:

```json
"overwinter": { "price": "2000", "upstreamCost": "16", "maxOutputTokens": 512, "provider": "local" }
```

`price` is what was paid and `upstreamCost` the service's estimate of what the model cost it,
both in atomic fUSD (6 decimals).
