/**
 * The Overwinter HTTP service: OpenAI-compatible chat completions, each call
 * paid through PQ-402 before its answer is released (docs/decisions/).
 */
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import type { Hex } from "@pq402/core";
import {
  describePayment,
  PqErc20Facilitator,
  PqPerennialFacilitator,
  type ChainReader,
  type QoreNetwork,
  type Settler,
} from "@pq402/scheme-qorechain";
import {
  PaymentGate,
  type GateRequest,
  type GateResponse,
  type GatewayIdentity,
  type HandlerResult,
  type PaidRequest,
  type PaidRoute,
} from "@pq402/server";
import { x402Facilitator } from "@x402/core/facilitator";
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  decodePaymentSignatureHeader,
} from "@x402/core/http";
import { BadRequest, errorBody, parseChatRequest, type CompletionBody } from "./chat.js";
import {
  estimateInputTokens,
  formatFusd,
  quote,
  upstreamCost,
  type ModelPrice,
  type PriceList,
} from "./prices.js";
import { KeyLocks, RateLimiter, Slots } from "./limits.js";
import { ResponseCache, retryKey } from "./replay.js";
import { Metrics, silentLogger, type LogFields, type Logger } from "./observe.js";
import { ProviderError, type Provider } from "./providers/provider.js";

export interface ServiceOptions {
  network: QoreNetwork;
  /** Reads keys, positions and balances; the facilitator verifies against it. */
  chain: ChainReader;
  /** Sends settlement transactions and pays their gas. */
  settler: Settler;
  /** The service's own account and keys: it is paid, opens requests and signs receipts. */
  gateway: GatewayIdentity;
  /** Accept `pq-perennial` payments from positions of this Perennial vault. */
  vault?: Hex;
  /** Accept `pq-erc20` payments through this `PQ402Escrow`. */
  escrow?: Hex;
  prices: PriceList;
  providers: Provider[];
  /** Largest request body, bytes. Default 256 KiB. */
  maxBodyBytes?: number;
  /** Most messages in one request. Default 64. */
  maxMessages?: number;
  /** Upstream time limit, ms. Default 60,000: shorter than a payment's 120 s validity. */
  upstreamTimeoutMs?: number;
  /** Free routes served before the service's own, e.g. the local chain's view. */
  extraRoutes?: (req: PaidRequest) => Promise<HandlerResult | undefined>;
  logger?: Logger;
  metrics?: Metrics;
  /** Requests per client address per minute. Default 120. */
  rateLimitPerMinute?: number;
  /** Paid requests running at once across the service. Default 16. */
  maxConcurrentPaid?: number;
  /** Take the client address from `X-Forwarded-For` (only behind a proxy you control). Default false. */
  trustProxy?: boolean;
}

/** What one request did, for its log line and the metrics. Never content. */
interface CallContext {
  id: string;
  route: string;
  model?: string | undefined;
  provider?: string | undefined;
  payer?: string | undefined;
  promptTokens?: number | undefined;
  completionTokens?: number | undefined;
  upstreamCost?: bigint | undefined;
  error?: string | undefined;
}

export interface Service {
  listener: RequestListener;
  metrics: Metrics;
  gate: PaymentGate;
  /** The chat completions path of each model, and the model it sells. */
  chatRoutes: Map<string, ModelPrice>;
}

const CHAT_PATH = "/v1/chat/completions";
/** How long a signed payment stays valid; the upstream time limit must be shorter. */
export const PAYMENT_TIMEOUT_SECONDS = 120;

const jsonResult = (status: number, value: unknown): HandlerResult => ({
  status,
  contentType: "application/json",
  body: new TextEncoder().encode(JSON.stringify(value)),
});

const pathOf = (target: string) => target.split("?")[0] ?? target;
const isModelsPath = (path: string) => path === "/v1/models" || /^\/m\/[^/]+\/v1\/models$/.test(path);

export function modelBasePath(id: string) {
  return `/m/${id}/v1`;
}

export function createService(options: ServiceOptions): Service {
  const { network, gateway } = options;
  const providers = new Map(options.providers.map((p) => [p.id, p]));
  // A model whose provider is not configured (no upstream key, say) is not sold.
  const servable = options.prices.models.filter((m) => providers.has(m.provider));
  if (!servable.some((m) => m.id === options.prices.defaultModel)) {
    throw new Error(`the default model ${options.prices.defaultModel} has no configured provider`);
  }
  const prices: PriceList = { defaultModel: options.prices.defaultModel, models: servable };

  // One route per model, so the price is known from the URL alone (ADR 001).
  const chatRoutes = new Map<string, ModelPrice>();
  const byId = new Map(prices.models.map((m) => [m.id, m]));
  chatRoutes.set(CHAT_PATH, byId.get(prices.defaultModel)!);
  for (const m of prices.models) chatRoutes.set(`${modelBasePath(m.id)}/chat/completions`, m);

  const routes: Record<string, PaidRoute> = {};
  for (const [path, m] of chatRoutes) {
    routes[`POST ${path}`] = {
      price: { asset: network.defaultAsset.address, amount: quote(m).amount.toString() },
      payTo: gateway.address,
      description: `One ${m.id} chat completion of up to ${m.maxOutputTokens} output tokens`,
      mimeType: "application/json",
      requestSealing: "required",
    };
  }

  const networks = [network.network];
  const reader = options.chain;
  const settler = options.settler;
  const facilitator = new x402Facilitator();
  if (options.vault) {
    facilitator.register(network.network, new PqPerennialFacilitator({ networks, reader, settler }));
  }
  if (options.escrow)
    facilitator.register(network.network, new PqErc20Facilitator({ networks, reader, settler }));
  const gate = new PaymentGate({
    network,
    ...(options.vault ? { vault: options.vault } : {}),
    ...(options.escrow ? { escrow: options.escrow } : {}),
    facilitator,
    kemKeys: reader,
    gateway,
    routes,
    maxTimeoutSeconds: PAYMENT_TIMEOUT_SECONDS,
  });

  const maxMessages = options.maxMessages ?? 64;
  const log = options.logger ?? silentLogger;
  const metrics = options.metrics ?? new Metrics();
  const started = Date.now();
  const schemes = [...(options.vault ? ["pq-perennial"] : []), ...(options.escrow ? ["pq-erc20"] : [])];
  const upstreamTimeoutMs = options.upstreamTimeoutMs ?? 60_000;

  function models(): HandlerResult {
    return jsonResult(200, {
      object: "list",
      data: prices.models.map((m) => {
        const q = quote(m);
        return {
          id: m.id,
          object: "model",
          created: 0,
          owned_by: "overwinter",
          overwinter: {
            default: m.id === prices.defaultModel,
            baseUrl: modelBasePath(m.id),
            price: q.amount.toString(),
            priceFusd: formatFusd(q.amount),
            asset: network.defaultAsset.address,
            network: network.network,
            maxInputTokens: m.maxInputTokens,
            maxOutputTokens: m.maxOutputTokens,
            inputPerMTok: m.inputPerMTok.toString(),
            outputPerMTok: m.outputPerMTok.toString(),
            ...(m.description ? { description: m.description } : {}),
          },
        };
      }),
    });
  }

  async function complete(m: ModelPrice, req: PaidRequest, ctx: CallContext): Promise<HandlerResult> {
    ctx.model = m.id;
    ctx.provider = m.provider;
    ctx.payer = req.payer;
    // One call in flight per payer, so a payer cannot race its own funds (ADR 005).
    const payer = req.payer ?? "";
    if (!payerLocks.tryAcquire(payer)) {
      ctx.error = "payer_busy";
      metrics.inc("overwinter_limit_refusals_total", { limit: "payer_in_flight" });
      return jsonResult(
        429,
        errorBody("this payer already has a call in flight", "rate_limit_error", "payer_busy"),
      );
    }
    try {
      return await completeLocked(m, req, ctx);
    } finally {
      payerLocks.release(payer);
    }
  }

  async function completeLocked(m: ModelPrice, req: PaidRequest, ctx: CallContext): Promise<HandlerResult> {
    let chat;
    try {
      chat = parseChatRequest(req.body, { maxMessages });
      if (chat.model !== undefined && chat.model !== m.id) {
        throw new BadRequest(
          `this route sells ${m.id}; send ${chat.model} to ${modelBasePath(chat.model)}/chat/completions`,
          "model_mismatch",
        );
      }
      const input = estimateInputTokens(chat.messages);
      if (input > m.maxInputTokens) {
        throw new BadRequest(
          `the prompt is up to ${input} tokens; ${m.id} accepts ${m.maxInputTokens}`,
          "context_length_exceeded",
        );
      }
    } catch (err) {
      if (err instanceof BadRequest) {
        ctx.error = err.code;
        return jsonResult(400, errorBody(err.message, "invalid_request_error", err.code));
      }
      throw err;
    }

    const provider = providers.get(m.provider)!;
    const maxTokens = Math.min(chat.maxTokens ?? m.maxOutputTokens, m.maxOutputTokens);
    let result;
    try {
      result = await provider.complete({
        model: m.upstreamModel ?? m.id,
        messages: chat.messages,
        maxTokens,
        ...(chat.temperature !== undefined ? { temperature: chat.temperature } : {}),
        ...(chat.topP !== undefined ? { topP: chat.topP } : {}),
        ...(chat.stop ? { stop: chat.stop } : {}),
        signal: AbortSignal.timeout(upstreamTimeoutMs),
      });
    } catch (err) {
      // Nothing is settled for a failed call (ADR 002).
      if (err instanceof ProviderError) {
        ctx.error = err.code;
        return jsonResult(err.status, errorBody("the model call failed", "upstream_error", err.code));
      }
      ctx.error = "upstream_failed";
      return jsonResult(502, errorBody("the model call failed", "upstream_error", "upstream_failed"));
    }

    const q = quote(m);
    const cost = upstreamCost(m, result.usage.promptTokens, result.usage.completionTokens);
    // The upstream has been paid for this call whether or not it settles.
    ctx.promptTokens = result.usage.promptTokens;
    ctx.completionTokens = result.usage.completionTokens;
    ctx.upstreamCost = cost;
    metrics.inc(
      "overwinter_upstream_tokens_total",
      { model: m.id, kind: "prompt" },
      result.usage.promptTokens,
    );
    metrics.inc(
      "overwinter_upstream_tokens_total",
      { model: m.id, kind: "completion" },
      result.usage.completionTokens,
    );
    metrics.inc("overwinter_upstream_cost_atomic_total", { model: m.id }, cost);
    if (cost > q.upstream) {
      metrics.inc("overwinter_cost_overruns_total", { model: m.id });
      log("warn", "upstream cost exceeded the quoted worst case", {
        id: ctx.id,
        model: m.id,
        promptTokens: result.usage.promptTokens,
        completionTokens: result.usage.completionTokens,
        upstreamCost: cost.toString(),
        quotedUpstream: q.upstream.toString(),
      });
    }
    const body: CompletionBody = {
      id: `chatcmpl-${crypto.randomUUID()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: m.id,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: result.content },
          finish_reason: result.finishReason,
        },
      ],
      usage: {
        prompt_tokens: result.usage.promptTokens,
        completion_tokens: result.usage.completionTokens,
        total_tokens: result.usage.promptTokens + result.usage.completionTokens,
      },
      overwinter: {
        price: q.amount.toString(),
        upstreamCost: cost.toString(),
        maxOutputTokens: maxTokens,
        provider: provider.id,
      },
    };
    return jsonResult(200, body);
  }

  async function health(): Promise<HandlerResult> {
    // One cheap chain read: a service that cannot reach the chain cannot verify or settle.
    let chain = "ok";
    try {
      await Promise.race([
        reader.now(),
        new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 5_000).unref()),
      ]);
    } catch {
      chain = "unreachable";
    }
    return jsonResult(chain === "ok" ? 200 : 503, {
      status: chain === "ok" ? "ok" : "degraded",
      chain,
      network: network.network,
      gateway: gateway.address,
      schemes,
      models: prices.models.map((m) => m.id),
      uptimeSeconds: Math.floor((Date.now() - started) / 1000),
    });
  }

  async function handler(req: PaidRequest, ctx: CallContext): Promise<HandlerResult> {
    const extra = await options.extraRoutes?.(req);
    if (extra) return extra;
    const path = pathOf(req.target);
    const method = req.method.toUpperCase();
    const model = chatRoutes.get(path);
    if (model && method === "POST") return complete(model, req, ctx);
    if (method === "GET" && isModelsPath(path)) return models();
    if (method === "GET" && path === "/health") return health();
    if (method === "GET" && path === "/metrics") {
      return {
        status: 200,
        contentType: "text/plain; version=0.0.4",
        body: new TextEncoder().encode(metrics.render()),
      };
    }
    return jsonResult(404, errorBody(`no route ${method} ${path}`, "invalid_request_error", "not_found"));
  }

  const maxBodyBytes = options.maxBodyBytes ?? 256 * 1024;
  const perAddress = new RateLimiter(options.rateLimitPerMinute ?? 120, 60_000);
  const paidSlots = new Slots(options.maxConcurrentPaid ?? 16);
  const payerLocks = new KeyLocks();

  // A settled response is kept for the payment's validity plus a minute (ADR 002).
  const replies = new ResponseCache((PAYMENT_TIMEOUT_SECONDS + 60) * 1000);

  /** A refusal before the gate: nothing is verified, nothing is charged. */
  function limited(
    route: string,
    status: number,
    limit: string,
    message: string,
    headers = {},
  ): GateResponse {
    metrics.inc("overwinter_limit_refusals_total", { limit });
    metrics.inc("overwinter_requests_total", { route, status: String(status) });
    return {
      status,
      headers: { "Content-Type": "application/json", ...headers },
      body: encodeJson(
        errorBody(message, status === 413 ? "invalid_request_error" : "rate_limit_error", limit),
      ),
    };
  }

  function refuse(
    res: ServerResponse,
    route: string,
    status: number,
    limit: string,
    message: string,
    headers = {},
  ) {
    send(res, limited(route, status, limit, message, headers));
  }

  function clientAddress(req: IncomingMessage): string {
    if (options.trustProxy) {
      const forwarded = req.headers["x-forwarded-for"];
      const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
      if (first) return first;
    }
    return req.socket.remoteAddress ?? "unknown";
  }

  async function serve(req: IncomingMessage, res: ServerResponse) {
    const target = req.url ?? "/";
    const route = routeLabel(pathOf(target));
    const body = await readBody(req, maxBodyBytes);
    if (!body) return refuse(res, route, 413, "body_too_large", "request body too large");
    const address = clientAddress(req);
    if (!perAddress.allow(address)) {
      return refuse(res, route, 429, "rate_limited", "too many requests from this address", {
        "Retry-After": String(perAddress.retryAfter(address)),
      });
    }
    const signature = req.headers["payment-signature"];
    const header = Array.isArray(signature) ? signature.join(", ") : signature;
    if (route !== "chat" || header === undefined) {
      send(res, await serveRequest(req, target, body));
      return;
    }
    // A paid request: an identical retry gets the first attempt's response (ADR 002).
    const key = retryKey(header, req.method ?? "GET", target, body);
    const { response, replayed } = await replies.respond(key, async () => {
      if (!paidSlots.tryAcquire()) {
        return limited(route, 503, "service_busy", "the service is at capacity", { "Retry-After": "2" });
      }
      try {
        return await serveRequest(req, target, body);
      } finally {
        paidSlots.release();
      }
    });
    if (replayed) {
      metrics.inc("overwinter_idempotent_replays_total");
      metrics.inc("overwinter_requests_total", { route, status: String(response.status) });
    }
    send(res, response);
  }

  async function serveRequest(req: IncomingMessage, target: string, body: Uint8Array): Promise<GateResponse> {
    const request: GateRequest = {
      method: req.method ?? "GET",
      target,
      url: new URL(target, `http://${req.headers.host ?? "localhost"}`).toString(),
      header: (name) => {
        const v = req.headers[name.toLowerCase()];
        return Array.isArray(v) ? v.join(", ") : v;
      },
      body,
    };
    const path = pathOf(target);
    const ctx: CallContext = { id: crypto.randomUUID(), route: routeLabel(path) };
    const t0 = performance.now();
    const out = await gate.handle(request, (paid) => handler(paid, ctx));
    if (out.status >= 400 && out.status !== 402) releaseUnsettled(gate, request);
    record(ctx, request, out, (performance.now() - t0) / 1000);
    return out;
  }

  function routeLabel(path: string): string {
    if (chatRoutes.has(path)) return "chat";
    if (isModelsPath(path)) return "models";
    if (path === "/health" || path === "/metrics") return path.slice(1);
    if (path.startsWith("/local-chain/")) return "local-chain";
    return "other";
  }

  /** One log line and the metrics for a finished request. */
  function record(ctx: CallContext, req: GateRequest, out: GateResponse, seconds: number) {
    const status = String(out.status);
    metrics.inc("overwinter_requests_total", { route: ctx.route, status });
    metrics.inc("overwinter_request_duration_seconds_sum", { route: ctx.route }, seconds);
    metrics.inc("overwinter_request_duration_seconds_count", { route: ctx.route });
    if (ctx.route !== "chat") return;

    const fields: LogFields = {
      id: ctx.id,
      method: req.method,
      route: ctx.route,
      status: out.status,
      ms: Math.round(seconds * 1000),
      model: ctx.model,
      provider: ctx.provider,
      payer: ctx.payer,
      promptTokens: ctx.promptTokens,
      completionTokens: ctx.completionTokens,
      upstreamCost: ctx.upstreamCost?.toString(),
      error: ctx.error,
    };
    const signed = req.header("PAYMENT-SIGNATURE");
    if (signed) {
      try {
        const p = decodePaymentSignatureHeader(signed);
        fields.scheme = p.accepted.scheme;
        fields.amount = p.accepted.amount;
      } catch {
        // Malformed; the gate refused it and the reason is below.
      }
    }
    const settledHeader = out.headers["PAYMENT-RESPONSE"];
    const requiredHeader = out.headers["PAYMENT-REQUIRED"];
    if (settledHeader) {
      const settled = decodePaymentResponseHeader(settledHeader);
      if (settled.success) {
        const scheme = String(fields.scheme ?? "unknown");
        fields.transaction = settled.transaction;
        metrics.inc("overwinter_payments_settled_total", { scheme });
        metrics.inc("overwinter_revenue_atomic_total", { scheme }, BigInt(String(fields.amount ?? "0")));
      } else {
        fields.error = settled.errorReason ?? "settlement_failed";
        metrics.inc("overwinter_settlement_failures_total");
      }
    } else if (requiredHeader && signed) {
      const reason = decodePaymentRequiredHeader(requiredHeader).error ?? "unknown";
      fields.error = reason;
      metrics.inc("overwinter_payment_refusals_total", { reason });
    } else if (out.status === 402) {
      fields.error = "payment_required";
    }
    log(out.status >= 500 ? "error" : "info", "chat completion", fields);
  }

  const listener: RequestListener = (req, res) => {
    serve(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify(errorBody("internal error", "server_error", "internal")));
    });
  };

  return { listener, gate, chatRoutes, metrics };
}

/**
 * A verified payment whose request the handler refused was never settled, so
 * it can still be used. PQ-402 0.2.0's gate nevertheless keeps its replay key
 * until the payment expires. For `pq-perennial` that key is the position's
 * current nonce, which only settlement advances: the agent's next payment
 * would carry the same nonce and be refused as a replay for up to two
 * minutes. Release the key, as the gate does for payments it never verified.
 * Remove once the gate does this itself.
 */
function releaseUnsettled(gate: PaymentGate, req: GateRequest) {
  const header = req.header("PAYMENT-SIGNATURE");
  if (!header) return;
  try {
    const payload = decodePaymentSignatureHeader(header);
    const view = describePayment(payload.accepted, payload.payload);
    const nonces = (gate as unknown as { nonces?: { release(key: string): void } }).nonces;
    if (view) nonces?.release(view.replayKey);
  } catch {
    // Not a payment the gate could have accepted: nothing to release.
  }
}

const encodeJson = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));

function send(res: ServerResponse, out: GateResponse) {
  res.writeHead(out.status, out.headers);
  res.end(Buffer.from(out.body.buffer, out.body.byteOffset, out.body.byteLength));
}

async function readBody(req: IncomingMessage, limit: number): Promise<Uint8Array | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > limit) return undefined;
    chunks.push(buf);
  }
  return new Uint8Array(Buffer.concat(chunks));
}
