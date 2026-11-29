// Keep your own OpenAI client; change only its fetch and base URL.
import OpenAI from "openai";
import { createPayingFetch, freshIdentity, localKeys } from "@pq-apps/overwinter-agent";

const serviceUrl = process.env.OVERWINTER_URL ?? "http://127.0.0.1:4020";
const identity = await freshIdentity();
const keys = localKeys(serviceUrl);
await keys.register(identity);
await keys.depositEscrow(identity.address, 10_000n);

const paying = createPayingFetch({
  identity, // signs each payment with ML-DSA-87 and opens each sealed answer
  keys, // where the service's keys and the agent's balance are read
  maxPrice: 5_000n, // never sign more than 0.005 fUSD for one call
});

const client = new OpenAI({
  apiKey: "none", // no account: each call is paid for instead
  baseURL: `${serviceUrl}/m/overwinter-local/v1`, // one base path per model, priced per call
  fetch: paying.fetch,
  maxRetries: 0, // an SDK retry would be a second payment; the paying fetch retries unpaid
});

try {
  const completion = await client.chat.completions.create({
    model: "overwinter-local",
    messages: [{ role: "user", content: "Summarise the price list in one line." }],
  });
  console.log(completion.choices[0]?.message.content);
  console.log("transaction", paying.lastPayment()?.settlement.transaction);
} catch (err) {
  // The SDK reports any fetch failure as a connection error; the paying fetch keeps the reason.
  throw paying.lastRefusal() ?? err;
}
