---
title: What is real on the testnet
description: What runs for real, what is simulated, and what exists only on the QoreChain testnet.
---

| | Local mode | QoreChain testnet |
|---|---|---|
| ML-DSA-87 signatures, ML-KEM-1024 sealing, receipts | real | real |
| Keys checked against | an in-memory registry | the chain's PQC precompile and key registry |
| Settlement | in memory; hashes are not on any chain | a transaction on the testnet |
| Money | in memory | fUSD and QOR, test tokens from the faucet |
| The model | the local model | the local model in the recorded runs; any OpenAI-compatible provider you configure |

**The local model is not a language model.** It reports what it received (message count,
bytes, a digest of the conversation, the last message), so the whole paid round trip can be
checked without paying any provider. It is deterministic.

**The accelerated budget vault is a test setting.** One of the budget vaults on the testnet
pays a simulated rate of 15,768% a year from a pre-funded test reserve, so a small deposit
visibly funds several calls in a demonstration. It is never a return.

**Testnet only.** The PQC precompiles, the ML-KEM-1024 key registry, EVM windows and the
account-abstraction module (spending rules) are switched on on the QoreChain testnet, not on
mainnet.
