# @pq-apps/overwinter

An inference service an AI agent pays for one call at a time, with no account
and no API key. It serves OpenAI-compatible chat completions; an unpaid call
gets `402 Payment Required` with a fixed price; the agent pays with an
ML-DSA-87 signed payment settled on QoreChain; the prompt and the answer are
sealed with ML-KEM-1024 to keys registered on chain.

```bash
npx @pq-apps/overwinter          # local mode: in-memory chain, deterministic local model
```

Configuration is by environment variable (`OVERWINTER_MODE`, `PORT`,
`UPSTREAM_BASE_URL`, `UPSTREAM_API_KEY`, `GATEWAY_MNEMONIC`, ...); the full list,
the design decisions and a recorded testnet run are in the
[repository](https://github.com/raldblox/overwinter).

As a library:

```ts
import { createService, DEFAULT_PRICES, LocalModel } from "@pq-apps/overwinter";
const service = createService({ network, chain, settler, gateway, escrow, prices: DEFAULT_PRICES, providers: [new LocalModel()] });
http.createServer(service.listener).listen(4020);
```

Works on the QoreChain testnet, whose post-quantum precompiles and key
registry are not on mainnet. MIT licence.
