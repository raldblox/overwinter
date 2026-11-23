# 006. The agent's allowance is a linked key under the chain's spending rules

- Status: accepted
- Date: 2026-11-23

## Context

An autonomous agent that pays per call needs money it can reach without a
person in the loop. The usual answers are bad: give it the owner's key, or
fund a wallet it controls outright. Either way a stolen agent key takes
everything it can reach.

So far the agent paid from fUSD in PQ-402's escrow, in its own name. That
bounds one payment (the price the agent signed) and the total at risk (the
escrow balance), but topping the escrow up is a transaction someone with the
funds must send, and nothing on chain limits how much flows to the agent over
time.

QoreChain's `abstractaccount` module (enabled on the testnet, chain v3.2.9 on
23 November 2026) lets an account link a second key with permissions, an
expiry and a spending rule that the chain enforces on every execution:

- the owner sends `MsgUpdateSpendingRules` and `MsgRegisterAuthenticator` in
  one transaction, with a possession proof from the linked key;
- the linked key signs `MsgExecuteEVM` digests (`evmAuthSignBytesV2`, bound to
  the chain, the account, the key, a per-key nonce, the call and its gas
  limit); anyone relays them and pays the fee, so the key needs no QOR and no
  EVM window;
- on the EVM lane the rule meters what a call actually moves: native value
  and the balance or allowance change of every listed ERC-20, per execution
  and per UTC day; `allowed_evm_calls` restricts targets and selectors;
- from chain v3.2.8 an execution that breaks the rule is still included in a
  block, as a code-0 transaction whose execution reports `success = false`
  and emits `abstractaccount_execution_failed`, and its nonce is consumed.

## Decision

Two accounts and one linked key:

| Key | Belongs to | Can do |
|---|---|---|
| Owner's account (ML-DSA-87, hybrid) | the person who funds the agent | everything; links and revokes the agent's key |
| Agent's account (its own ML-DSA-87 and ML-KEM-1024 keys) | the agent | signs PQ-402 payments from its escrow balance; receives sealed answers |
| Agent's linked key (ed25519, derived from the agent's phrase) | the agent, acting for the owner's account | only what the rule allows, until it expires |

The rule linked to the owner's account:

- denoms: fUSD only (`erc20/0x97143B771D34ddb9130b807b135Ae675A5a963CA`);
- per execution and per UTC day: two fUSD amounts the owner chooses
  (the testnet run uses 0.004 and 0.01);
- calls: `depositFor(address,uint256)` on PQ-402's escrow only, so the only
  thing the linked key can do with the owner's money is credit an escrow
  balance;
- permission `evm`, expiry at most 30 days.

The owner also approves the escrow for a bounded allowance, a third ceiling
the owner sets with its own key.

The agent tops up its own escrow balance by signing a `MsgExecuteEVM` that
calls `depositFor(agent, amount)` from the owner's account; the service (or
any relayer) broadcasts it. Each paid call is then an ordinary `pq-erc20`
payment signed by the agent's ML-DSA-87 key.

`agent/src/allowance.ts` holds the rule, the link messages and the top-up
message; `service/scripts/testnet.ts` runs the steps on the testnet.

## What limits what

| Limit | Enforced by | Bounds |
|---|---|---|
| Price per call | the agent (`maxPrice`) and its ML-DSA-87 signature | one payment |
| Escrow balance | `PQ402Escrow` | what the agent can pay before it tops up again |
| Spending rule | the chain | what the linked key moves from the owner's account per execution and per day, to which contract, until when |
| Escrow allowance | fUSD's `allowance` | the total the escrow may pull from the owner's account |
| Revocation | the owner (`MsgRevokeAuthenticator`) | stops the linked key at once |

## Consequences

- A stolen linked key (a classical ed25519 key) can move at most the daily
  limit from the owner's account per day, only into an escrow balance, until
  the link expires or is revoked. It cannot change the rule, link or revoke
  keys, or call anything else.
- A stolen agent ML-DSA-87 key can spend the agent's escrow balance, which
  the rule keeps small.
- The owner's own key is not limited by the rule.
- A refused top-up costs the relayer a fee and consumes the key's nonce;
  the client checks the amount against the rule before it signs, so only a
  deliberate test sends one.
- `MsgUpdateSpendingRules` replaces an account's rules wholesale; an owner
  account that already has rules must merge them first.
- On QoreChain mainnet the module is disabled today; this works on the
  testnet only.
