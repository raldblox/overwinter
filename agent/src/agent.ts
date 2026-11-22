/**
 * An agent that asks a model questions and pays for each answer itself.
 *
 * It uses the official OpenAI SDK unchanged, pointed at an Overwinter base
 * URL. Underneath, the SDK's `fetch` is PQ-402's paying fetch: it answers the
 * service's 402 by signing a Perennial `spend` with the agent's ML-DSA-87
 * key, seals the prompt to the service's registered ML-KEM-1024 key, checks
 * the service's signed receipt against its on-chain key and opens the sealed
 * answer with the agent's own key.
 */
import { createPq402Fetch, Pq402Error, type KeyDirectory, type PaymentOutcome } from "@pq402/client";
import { qorechainTestnet } from "@pq402/scheme-qorechain";
import OpenAI from "openai";
import type { AgentIdentity } from "./identity.js";

export interface AgentOptions {
  /** The service's origin, e.g. `http://127.0.0.1:4020`. */
  serviceUrl: string;
  /** The model to buy; its base path `/m/<model>/v1` carries its price. Default `overwinter-local`. */
  model?: string;
  identity: AgentIdentity;
  keys: KeyDirectory;
  /** Pay from this Perennial position (the agent is its beneficiary); otherwise from the escrow. */
  positionId?: bigint;
  /** Never sign a payment above this, atomic fUSD. */
  maxPrice: bigint;
  /** Times a paid request is resent, unchanged, after a network failure. Default 2. */
  retries?: number;
  fetch?: typeof fetch;
}

export interface Answer {
  text: string;
  model: string;
  usage?: { prompt_tokens: number; completion_tokens: number };
  /** What was paid, how, and the transaction; the receipt was verified before the answer was opened. */
  payment: PaymentOutcome;
}

type Init = { method?: string; headers?: Record<string, string>; body?: string | Uint8Array };

/** Resend a paid request that failed on the network: the service answers an identical retry from memory. */
function retrying(base: typeof fetch, retries: number): typeof fetch {
  return async (input, init) => {
    const paid = new Headers(init?.headers).has("PAYMENT-SIGNATURE");
    for (let attempt = 0; ; attempt++) {
      try {
        return await base(input, init);
      } catch (err) {
        if (!paid || attempt >= retries) throw err;
      }
    }
  };
}

export function createAgent(o: AgentOptions) {
  let last: PaymentOutcome | undefined;
  // Why a payment was not made; the OpenAI SDK reports any fetch failure only as a connection error.
  let refused: unknown;
  const pay = createPq402Fetch({
    payer: o.identity.address,
    mldsaSecretKey: o.identity.mldsa.secretKey,
    sealKeys: o.identity.seal,
    keys: o.keys,
    chainId: qorechainTestnet.chainId,
    maxAmount: o.maxPrice,
    ...(o.positionId !== undefined ? { perennial: { positionId: o.positionId } } : {}),
    fetch: retrying(o.fetch ?? fetch, o.retries ?? 2),
  });

  // The adapter between the SDK's fetch and PQ-402's: plain headers, the body as sent.
  const paying = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : input;
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const request: Init = { headers, ...(init?.method ? { method: init.method } : {}) };
    if (typeof init?.body === "string" || init?.body instanceof Uint8Array) request.body = init.body;
    let res;
    try {
      res = await pay(url, request);
    } catch (err) {
      if (err instanceof Pq402Error) refused = err;
      throw err;
    }
    last = res.payment;
    return res;
  };

  const base = o.serviceUrl.replace(/\/+$/, "");
  const model = o.model ?? "overwinter-local";
  const client = new OpenAI({
    apiKey: "none", // no account: every call is paid for instead
    baseURL: `${base}/m/${model}/v1`,
    fetch: paying,
    maxRetries: 0, // an SDK retry would be a new payment; network retries happen below, unpaid
  });

  return {
    async ask(question: string, system?: string): Promise<Answer> {
      last = undefined;
      refused = undefined;
      const completion = await client.chat.completions
        .create({
          model,
          messages: [
            ...(system ? [{ role: "system" as const, content: system }] : []),
            { role: "user", content: question },
          ],
        })
        .catch((err: unknown) => {
          throw refused ?? err;
        });
      if (!last) throw new Error("the service answered without a payment");
      return {
        text: completion.choices[0]?.message.content ?? "",
        model: completion.model,
        ...(completion.usage
          ? {
              usage: {
                prompt_tokens: completion.usage.prompt_tokens,
                completion_tokens: completion.usage.completion_tokens,
              },
            }
          : {}),
        payment: last,
      };
    },
  };
}
