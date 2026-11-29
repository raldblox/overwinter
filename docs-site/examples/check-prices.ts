// See what each model in a price list will charge per call, before you deploy it.
import { readFileSync } from "node:fs";
import { formatFusd, parsePriceList, quote } from "@pq-apps/overwinter";

const file = process.argv[2] ?? new URL("./prices.json", import.meta.url);
const list = parsePriceList(readFileSync(file, "utf8")); // throws on a typo or a free model

for (const model of list.models) {
  const q = quote(model);
  console.log(
    `${model.id}: ${formatFusd(q.amount)} fUSD a call (worst-case upstream cost ${formatFusd(q.upstream)} fUSD)`,
  );
}
