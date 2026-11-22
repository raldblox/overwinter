/** A chat message as the service passes it to a provider: text only. */
export interface ChatMessage {
  role: "system" | "developer" | "user" | "assistant";
  content: string;
}

export interface CompletionRequest {
  /** The provider's own model name. */
  model: string;
  messages: ChatMessage[];
  /** Already capped at the model's `maxOutputTokens`. */
  maxTokens: number;
  temperature?: number;
  topP?: number;
  stop?: string[];
  /** Aborted when the upstream time limit runs out. */
  signal: AbortSignal;
}

export interface CompletionResult {
  content: string;
  finishReason: "stop" | "length";
  usage: { promptTokens: number; completionTokens: number };
}

/** Where completions come from. One implementation per kind of upstream. */
export interface Provider {
  /** Matches `provider` in the price list. */
  readonly id: string;
  complete(request: CompletionRequest): Promise<CompletionResult>;
}

/**
 * A provider failed. `status` is the HTTP status the service answers with;
 * `code` is a short, fixed string that is safe to log. The upstream's own
 * error body is never carried, because it can quote the prompt.
 */
export class ProviderError extends Error {
  constructor(
    readonly status: 502 | 504,
    readonly code: string,
  ) {
    super(`provider failed: ${code}`);
    this.name = "ProviderError";
  }
}
