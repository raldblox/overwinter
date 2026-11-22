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
import { decodePaymentSignatureHeader } from "@x402/core/http";
import { BadRequest, errorBody, parseChatRequest, type CompletionBody } from "./chat.js";
import {
  estimateInputTokens,
  formatFusd,
  quote,
  upstreamCost,
  type ModelPrice,
  type PriceList,
} from "./prices.js";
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
}

export interface Service {
  listener: RequestListener;
  gate: PaymentGate;
  /** The chat completions path of each model, and the model it sells. */
  chatRoutes: Map<string, ModelPrice>;
}

const CHAT_PATH = "/v1/chat/completions";

const jsonResult = (status: number, value: unknown): HandlerResult => ({
  status,
  contentType: "application/json",
  body: new TextEncoder().encode(JSON.stringify(value)),
});

const pathOf = (target: string) => target.split("?")[0] ?? target;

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
  });

  const maxMessages = options.maxMessages ?? 64;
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

  async function complete(m: ModelPrice, req: PaidRequest): Promise<HandlerResult> {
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
      if (err instanceof BadRequest)
        return jsonResult(400, errorBody(err.message, "invalid_request_error", err.code));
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
      if (err instanceof ProviderError)
        return jsonResult(err.status, errorBody("the model call failed", "upstream_error", err.code));
      return jsonResult(502, errorBody("the model call failed", "upstream_error", "upstream_failed"));
    }

    const q = quote(m);
    const cost = upstreamCost(m, result.usage.promptTokens, result.usage.completionTokens);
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

  async function handler(req: PaidRequest): Promise<HandlerResult> {
    const extra = await options.extraRoutes?.(req);
    if (extra) return extra;
    const path = pathOf(req.target);
    const method = req.method.toUpperCase();
    const model = chatRoutes.get(path);
    if (model && method === "POST") return complete(model, req);
    if (method === "GET" && (path === "/v1/models" || /^\/m\/[^/]+\/v1\/models$/.test(path))) return models();
    if (method === "GET" && path === "/health") {
      return jsonResult(200, { status: "ok", network: network.network, gateway: gateway.address });
    }
    return jsonResult(404, errorBody(`no route ${method} ${path}`, "invalid_request_error", "not_found"));
  }

  const maxBodyBytes = options.maxBodyBytes ?? 256 * 1024;

  async function serve(req: IncomingMessage, res: ServerResponse) {
    const body = await readBody(req, maxBodyBytes);
    if (!body) {
      send(res, {
        status: 413,
        headers: { "Content-Type": "application/json" },
        body: encodeJson(errorBody("request body too large", "invalid_request_error", "body_too_large")),
      });
      return;
    }
    const target = req.url ?? "/";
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
    const out = await gate.handle(request, handler);
    if (out.status >= 400 && out.status !== 402) releaseUnsettled(gate, request);
    send(res, out);
  }

  const listener: RequestListener = (req, res) => {
    serve(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify(errorBody("internal error", "server_error", "internal")));
    });
  };

  return { listener, gate, chatRoutes };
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
