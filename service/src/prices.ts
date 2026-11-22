/**
 * The price list and per-call quotes (docs/decisions/001-price-each-call-at-its-worst-case.md).
 *
 * Amounts are atomic units of the payment asset: fUSD has 6 decimals, so
 * 1,000,000 is 1 fUSD and 2,000 is 0.002 fUSD. All arithmetic is bigint and
 * rounds up.
 */

/** One model the service sells. */
export interface ModelPrice {
  /** The id agents use, in the body's `model` and in the route `/m/<id>/v1/...`. */
  id: string;
  /** Which provider serves it: `local` or `upstream`. */
  provider: string;
  /** The model name sent to the provider; defaults to `id`. */
  upstreamModel?: string;
  /** What the provider charges, atomic fUSD per million input tokens. */
  inputPerMTok: bigint;
  /** What the provider charges, atomic fUSD per million output tokens. */
  outputPerMTok: bigint;
  /** Largest prompt accepted, by the byte bound of `estimateInputTokens`. */
  maxInputTokens: number;
  /** `max_tokens` sent upstream, whatever the client asked for above it. */
  maxOutputTokens: number;
  /** Margin over the upstream cost, in basis points (5,000 = 50%). */
  marginBps: number;
  /** Added to every call for the settlement transaction's gas, atomic fUSD. */
  settlementFee: bigint;
  /** The quote is rounded up to a multiple of this, atomic fUSD. */
  roundTo: bigint;
  description?: string;
}

export interface PriceList {
  /** The model `/v1/chat/completions` serves. */
  defaultModel: string;
  models: ModelPrice[];
}

export interface Quote {
  model: string;
  /** Worst-case upstream cost of one call, atomic fUSD. */
  upstream: bigint;
  /** What the agent pays for one call, atomic fUSD. */
  amount: bigint;
}

const MILLION = 1_000_000n;
const BPS = 10_000n;

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const roundUp = (a: bigint, step: bigint) => (step <= 1n ? a : ceilDiv(a, step) * step);

/** Upstream cost of a call with these token counts, rounded up to an atomic unit. */
export function upstreamCost(m: ModelPrice, inputTokens: number, outputTokens: number): bigint {
  return ceilDiv(BigInt(inputTokens) * m.inputPerMTok + BigInt(outputTokens) * m.outputPerMTok, MILLION);
}

/** The per-call price: the worst case at the model's caps, plus margin and gas, rounded up. */
export function quote(m: ModelPrice): Quote {
  const upstream = upstreamCost(m, m.maxInputTokens, m.maxOutputTokens);
  const withMargin = ceilDiv(upstream * (BPS + BigInt(m.marginBps)), BPS);
  return { model: m.id, upstream, amount: roundUp(withMargin + m.settlementFee, m.roundTo) };
}

/** Tokens a chat template adds around each message, generously. */
export const TOKENS_PER_MESSAGE = 8;

/**
 * An upper bound on the input tokens of `messages`. Byte-level BPE tokenizers
 * emit at most one token per byte, so the UTF-8 length of every string in the
 * messages, plus a per-message allowance for the template, bounds the count.
 */
export function estimateInputTokens(messages: readonly { role: string; content: string }[]): number {
  const enc = new TextEncoder();
  let n = 0;
  for (const m of messages)
    n += enc.encode(m.role).length + enc.encode(m.content).length + TOKENS_PER_MESSAGE;
  return n;
}

/** fUSD amount for people: `2000n` → `"0.002"`. */
export function formatFusd(atomic: bigint): string {
  const whole = atomic / MILLION;
  const frac = (atomic % MILLION).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

/**
 * The list a deployment starts with. The upstream entry's rates are an example
 * of a small hosted model ($0.15 and $0.60 per million tokens, 1 fUSD = $1);
 * an operator replaces them with its provider's rates in `OVERWINTER_PRICES`.
 */
export const DEFAULT_PRICES: PriceList = {
  defaultModel: "overwinter-local",
  models: [
    {
      id: "overwinter-local",
      provider: "local",
      description: "Deterministic local model for tests and demonstrations; no upstream, no LLM.",
      inputPerMTok: 150_000n,
      outputPerMTok: 600_000n,
      maxInputTokens: 4_096,
      maxOutputTokens: 512,
      marginBps: 5_000,
      settlementFee: 600n,
      roundTo: 1_000n,
    },
    {
      id: "small",
      provider: "upstream",
      upstreamModel: "gpt-4o-mini",
      description: "A small hosted model through the configured OpenAI-compatible upstream.",
      inputPerMTok: 150_000n,
      outputPerMTok: 600_000n,
      maxInputTokens: 4_096,
      maxOutputTokens: 512,
      marginBps: 5_000,
      settlementFee: 600n,
      roundTo: 1_000n,
    },
  ],
};

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function int(value: unknown, field: string, min = 0): number {
  const n = typeof value === "number" ? value : Number.NaN;
  if (!Number.isSafeInteger(n) || n < min)
    throw new Error(`price list: ${field} must be an integer >= ${min}`);
  return n;
}

function atomic(value: unknown, field: string, min = 0n): bigint {
  if (typeof value !== "string" && typeof value !== "number") {
    throw new Error(`price list: ${field} must be a decimal string of atomic units`);
  }
  const s = String(value);
  if (!/^[0-9]+$/.test(s)) throw new Error(`price list: ${field} must be a decimal string of atomic units`);
  const n = BigInt(s);
  if (n < min) throw new Error(`price list: ${field} must be at least ${min}`);
  return n;
}

/**
 * Parse a price list from JSON. Atomic amounts are decimal strings (or safe
 * integers); unknown fields are refused so a typo cannot silently drop a price.
 */
export function parsePriceList(json: string): PriceList {
  const raw = JSON.parse(json) as unknown;
  if (!raw || typeof raw !== "object") throw new Error("price list: not an object");
  const { defaultModel, models } = raw as Record<string, unknown>;
  if (!Array.isArray(models) || models.length === 0)
    throw new Error("price list: models must be a non-empty array");
  const known = new Set([
    "id",
    "provider",
    "upstreamModel",
    "inputPerMTok",
    "outputPerMTok",
    "maxInputTokens",
    "maxOutputTokens",
    "marginBps",
    "settlementFee",
    "roundTo",
    "description",
  ]);
  const parsed = models.map((entry, i): ModelPrice => {
    if (!entry || typeof entry !== "object") throw new Error(`price list: models[${i}] is not an object`);
    const e = entry as Record<string, unknown>;
    for (const k of Object.keys(e))
      if (!known.has(k)) throw new Error(`price list: models[${i}].${k} is unknown`);
    if (typeof e.id !== "string" || !MODEL_ID.test(e.id))
      throw new Error(`price list: models[${i}].id is invalid`);
    if (typeof e.provider !== "string" || !e.provider)
      throw new Error(`price list: models[${i}].provider is missing`);
    const m: ModelPrice = {
      id: e.id,
      provider: e.provider,
      inputPerMTok: atomic(e.inputPerMTok, `${e.id}.inputPerMTok`),
      outputPerMTok: atomic(e.outputPerMTok, `${e.id}.outputPerMTok`),
      maxInputTokens: int(e.maxInputTokens, `${e.id}.maxInputTokens`, 1),
      maxOutputTokens: int(e.maxOutputTokens, `${e.id}.maxOutputTokens`, 1),
      marginBps: int(e.marginBps, `${e.id}.marginBps`),
      settlementFee: atomic(e.settlementFee ?? "0", `${e.id}.settlementFee`),
      roundTo: atomic(e.roundTo ?? "1", `${e.id}.roundTo`, 1n),
    };
    if (e.upstreamModel !== undefined) {
      if (typeof e.upstreamModel !== "string" || !e.upstreamModel) {
        throw new Error(`price list: ${e.id}.upstreamModel is invalid`);
      }
      m.upstreamModel = e.upstreamModel;
    }
    if (typeof e.description === "string") m.description = e.description;
    if (quote(m).amount === 0n) throw new Error(`price list: ${e.id} would be free; set a rate or a fee`);
    return m;
  });
  const ids = new Set<string>();
  for (const m of parsed) {
    if (ids.has(m.id)) throw new Error(`price list: model ${m.id} is listed twice`);
    ids.add(m.id);
  }
  const def = typeof defaultModel === "string" ? defaultModel : parsed[0]!.id;
  if (!ids.has(def)) throw new Error(`price list: defaultModel ${def} is not in models`);
  return { defaultModel: def, models: parsed };
}
