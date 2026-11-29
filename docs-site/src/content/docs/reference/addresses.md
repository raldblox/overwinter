---
title: Addresses
description: The QoreChain testnet, the contracts Overwinter settles through, and the accounts of the recorded runs.
---

## Network

| | |
|---|---|
| Chain | QoreChain testnet, `qorechain-diana` |
| EVM chain id | `9800` (`eip155:9800`) |
| EVM JSON-RPC | `https://evm-testnet.qore.host` |
| REST | `https://api-testnet.qore.host` |
| Faucet | <https://dashboard.qorechain.io/faucet> |
| Explorer | <https://explore.qore.network> (switch it to the testnet; it finds native transactions, not EVM ones) |
| PQC precompiles | `pqcVerify` at `0x…0a01`, `pqcKeyStatus` at `0x…0a02` |

The post-quantum precompiles, the key registry and the account-abstraction module Overwinter
relies on are on the testnet, not on QoreChain mainnet.

## Contracts

| Address | What it is |
|---|---|
| `0x97143B771D34ddb9130b807b135Ae675A5a963CA` | fUSD, the testnet dollar token (6 decimals) |
| `0xb7384fe171670fba5af74fc8f5aa99ef084025cd` | The escrow that settles payments from fUSD deposits (`pq-erc20`) |
| `0x496AAa4D585B97c8a26095D97Af4bBfAd473798c` | A budget vault with an accelerated test rate (simulated, never a return), used for payments from a budget (`pq-perennial`) |
| `0x76DAC5461fF361f911e5F39810c9455a6180C180` | A budget vault without yield, used in the first recorded run |

## Accounts of the recorded runs

| Account | Role |
|---|---|
| `qor1sfwzuq5zc35pltf0n863f57nqq7dyapj6gqlyg` (`0x825c2e0282c4681fad2f99F514d3D3003cd27432`) | The service (paid, relays settlements and top-ups, pays gas) and the agent's owner; in the first two runs it also played the agent. |
| `qor1mru8pt69vrsenpad4rhe4gkldnpsel6sqvqhlg` (`0xd8f870af4560E19987adA8ef9Aa2Df6cc30cFF50`) | The reference agent's own account, with its own registered ML-DSA-87 and ML-KEM-1024 keys. |
| ed25519 `7a2341c35a44ee257a8b5bf4518982d6d5ea5a8bbc2776d89bd1ebe97afee00c` | The agent's allowance key, linked to the owner's account under the spending rule. |
