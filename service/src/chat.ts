/**
 * The OpenAI chat completions request the service accepts, and the response
 * it returns. Only what a single, non-streamed, text-only completion needs;
 * fields the OpenAI SDKs add for their own bookkeeping are ignored.
 */
import type { ChatMessage } from "./providers/provider.js";

export interface ChatRequest {
  model?: string;
  messages: ChatMessage[];
  /** What the client asked for, before the model's cap. */
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  stop?: string[];
}

export interface ChatLimits {
  maxMessages: number;
}

const ROLES = new Set(["system", "developer", "user", "assistant"]);

export class BadRequest extends Error {
  constructor(
    message: string,
    readonly code = "invalid_request",
  ) {
    super(message);
    this.name = "BadRequest";
  }
}

/** Message content: a string, or an array of `{ type: "text", text }` parts. */
function textOf(content: unknown, i: number): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part: unknown, j) => {
        const p = part as { type?: unknown; text?: unknown } | null;
        if (p?.type !== "text" || typeof p.text !== "string") {
          throw new BadRequest(`messages[${i}].content[${j}]: only text parts are supported`);
        }
        return p.text;
      })
      .join("");
  }
  throw new BadRequest(`messages[${i}].content must be a string or text parts`);
}

function optionalNumber(body: Record<string, unknown>, field: string, min: number, max: number) {
  const v = body[field];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) {
    throw new BadRequest(`${field} must be a number from ${min} to ${max}`);
  }
  return v;
}

/** Parse and check a chat completions request body. Throws `BadRequest`. */
export function parseChatRequest(bytes: Uint8Array, limits: ChatLimits): ChatRequest {
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new BadRequest("the body must be a JSON object");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new BadRequest("the body must be a JSON object");
  }
  const b = body as Record<string, unknown>;
  if (b.stream === true) {
    throw new BadRequest(
      "streaming is not supported: each answer is sealed and settled whole",
      "unsupported",
    );
  }
  if (b.n !== undefined && b.n !== null && b.n !== 1) throw new BadRequest("n must be 1", "unsupported");
  if (b.tools !== undefined || b.functions !== undefined) {
    throw new BadRequest("tools are not supported", "unsupported");
  }
  if (!Array.isArray(b.messages) || b.messages.length === 0) {
    throw new BadRequest("messages must be a non-empty array");
  }
  if (b.messages.length > limits.maxMessages) {
    throw new BadRequest(`at most ${limits.maxMessages} messages per request`, "too_many_messages");
  }
  const messages = b.messages.map((m: unknown, i): ChatMessage => {
    const msg = m as { role?: unknown; content?: unknown } | null;
    if (typeof msg?.role !== "string" || !ROLES.has(msg.role)) {
      throw new BadRequest(`messages[${i}].role must be system, developer, user or assistant`);
    }
    return { role: msg.role as ChatMessage["role"], content: textOf(msg.content, i) };
  });

  const out: ChatRequest = { messages };
  if (b.model !== undefined) {
    if (typeof b.model !== "string") throw new BadRequest("model must be a string");
    out.model = b.model;
  }
  const maxTokens =
    optionalNumber(b, "max_completion_tokens", 1, Number.MAX_SAFE_INTEGER) ??
    optionalNumber(b, "max_tokens", 1, Number.MAX_SAFE_INTEGER);
  if (maxTokens !== undefined) {
    if (!Number.isInteger(maxTokens)) throw new BadRequest("max_tokens must be an integer");
    out.maxTokens = maxTokens;
  }
  const temperature = optionalNumber(b, "temperature", 0, 2);
  if (temperature !== undefined) out.temperature = temperature;
  const topP = optionalNumber(b, "top_p", 0, 1);
  if (topP !== undefined) out.topP = topP;
  if (b.stop !== undefined && b.stop !== null) {
    const stop = typeof b.stop === "string" ? [b.stop] : b.stop;
    if (!Array.isArray(stop) || stop.length > 4 || !stop.every((s) => typeof s === "string")) {
      throw new BadRequest("stop must be a string or up to 4 strings");
    }
    out.stop = stop as string[];
  }
  return out;
}

export interface CompletionBody {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: {
    index: 0;
    message: { role: "assistant"; content: string };
    finish_reason: "stop" | "length";
  }[];
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  /** What this call cost, in atomic fUSD (6 decimals). Not part of the OpenAI schema; clients ignore it. */
  overwinter: {
    price: string;
    upstreamCost: string;
    maxOutputTokens: number;
    provider: string;
  };
}

/** An error body in the shape OpenAI clients parse. */
export function errorBody(message: string, type: string, code: string) {
  return { error: { message, type, code } };
}
