# 003. The operator pays upstream providers, off chain, out of fUSD revenue

- Status: accepted
- Date: 2026-11-22

## Context

An agent holds fUSD on QoreChain, or a Perennial position that pays in fUSD.
Model providers want a card, prepaid credits, or a stablecoin on another
chain, behind an API key. Someone has to stand between the two currencies,
and someone has to pay the gas that settles each call on QoreChain.

Options:

1. **Pass-through keys.** The agent brings its own provider key; the service
   only relays. Then the agent needs an account and a card with the
   provider, which is the thing Overwinter exists to remove.
2. **The service settles with the provider on chain per call.** No provider
   accepts payment on QoreChain today, and per-call cross-chain transfers
   would cost more than the calls.
3. **The service is the merchant.** It is paid in fUSD on QoreChain, holds
   one provider account and key, pays the provider in whatever the provider
   bills in, and pays the settlement gas in QOR.

## Decision

Option 3. The operator of an Overwinter deployment:

- holds the upstream API key, read from the environment variable
  `UPSTREAM_API_KEY` (never from a file in the repository, never logged,
  never sent anywhere but the configured upstream's `Authorization` header);
- receives each call's price in fUSD at the gateway account (`payTo`);
- pays the provider off chain, in the provider's own currency, from its own
  funds, and converts fUSD revenue when and how it chooses. Overwinter does
  not automate the conversion;
- pays the gas of every settlement in QOR from the gateway account (PQ-402's
  facilitator relays the transaction; the agent sends none and needs no QOR).

Both costs are in the price: the upstream cost through the per-token rates
and the margin, the gas through `settlementFee` (ADR 001).

The service is self-hostable: anyone can run it with their own provider key
and gateway account. An agent chooses a service by its price list and its
on-chain gateway key, not by an account it opened.

## Consequences

- The agent's side has one currency (fUSD) and no accounts; the operator's
  side carries the provider relationship, the currency conversion and the
  float. That is the service being sold.
- The operator is exposed to the provider's price changes between a
  price-list update and the bill. The margin covers small drift; the price
  list is reloaded on restart.
- On the testnet fUSD and QOR are test tokens. Nothing here is a statement
  about real-money economics; the README says so.
- A deployment without `UPSTREAM_API_KEY` serves only the local model, which
  costs nothing upstream.
