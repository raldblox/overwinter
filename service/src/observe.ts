/**
 * Structured logs and Prometheus metrics (docs/decisions/004-log-payments-never-content.md).
 * Nothing here ever receives a prompt, an answer, a payment header or a key.
 */

export type LogFields = Record<string, string | number | boolean | undefined>;
export type Logger = (level: "info" | "warn" | "error", msg: string, fields?: LogFields) => void;

/** One JSON line per call on `write` (stdout by default). Undefined fields are dropped. */
export function jsonLogger(write: (line: string) => void = (l) => process.stdout.write(`${l}\n`)): Logger {
  return (level, msg, fields = {}) => {
    const line: Record<string, unknown> = { ts: new Date().toISOString(), level, msg };
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) line[k] = v;
    write(JSON.stringify(line));
  };
}

export const silentLogger: Logger = () => undefined;

type Labels = Record<string, string>;

interface Family {
  help: string;
  type: "counter" | "gauge";
  values: Map<string, { labels: Labels; value: number | bigint }>;
}

const labelKey = (labels: Labels) =>
  Object.keys(labels)
    .sort()
    .map((k) => `${k}=${labels[k]}`)
    .join(",");

const escape = (v: string) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");

/**
 * Counters with labels, rendered in the Prometheus text format. Labels never
 * carry payer addresses or request content; amounts in atomic fUSD are kept
 * as bigint so they never lose precision.
 */
export class Metrics {
  private readonly families = new Map<string, Family>();

  constructor() {
    this.define("overwinter_requests_total", "HTTP requests by route and status.");
    this.define("overwinter_request_duration_seconds_sum", "Total time spent answering, by route.");
    this.define("overwinter_request_duration_seconds_count", "Requests timed, by route.");
    this.define("overwinter_payments_settled_total", "Payments settled on chain, by scheme.");
    this.define(
      "overwinter_revenue_atomic_total",
      "Atomic fUSD received through settled payments, by scheme.",
    );
    this.define("overwinter_payment_refusals_total", "Payments refused before settlement, by reason code.");
    this.define("overwinter_settlement_failures_total", "Calls whose model ran but whose settlement failed.");
    this.define("overwinter_upstream_tokens_total", "Tokens the providers reported, by model and kind.");
    this.define("overwinter_upstream_cost_atomic_total", "Estimated upstream cost in atomic fUSD, by model.");
    this.define(
      "overwinter_cost_overruns_total",
      "Calls whose upstream cost exceeded the quoted worst case.",
    );
    this.define("overwinter_limit_refusals_total", "Requests refused by an abuse limit, by limit.");
    this.define("overwinter_idempotent_replays_total", "Paid responses sent again to an identical retry.");
  }

  private define(name: string, help: string, type: Family["type"] = "counter") {
    this.families.set(name, { help, type, values: new Map() });
  }

  inc(name: string, labels: Labels = {}, by: number | bigint = 1) {
    const family = this.families.get(name);
    if (!family) throw new Error(`unknown metric ${name}`);
    const key = labelKey(labels);
    const cur = family.values.get(key);
    if (!cur) {
      family.values.set(key, { labels, value: by });
    } else if (typeof cur.value === "bigint" || typeof by === "bigint") {
      cur.value = BigInt(cur.value) + BigInt(by);
    } else {
      cur.value += by;
    }
  }

  /** The current value, for tests. */
  get(name: string, labels: Labels = {}): number | bigint {
    return this.families.get(name)?.values.get(labelKey(labels))?.value ?? 0;
  }

  render(): string {
    const out: string[] = [];
    for (const [name, f] of this.families) {
      out.push(`# HELP ${name} ${f.help}`, `# TYPE ${name} ${f.type}`);
      for (const { labels, value } of f.values.values()) {
        const l = Object.entries(labels)
          .map(([k, v]) => `${k}="${escape(v)}"`)
          .join(",");
        out.push(`${name}${l ? `{${l}}` : ""} ${value.toString()}`);
      }
    }
    return `${out.join("\n")}\n`;
  }
}
