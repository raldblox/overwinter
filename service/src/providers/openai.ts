import { ProviderError, type CompletionRequest, type CompletionResult, type Provider } from "./provider.js";

export interface OpenAICompatibleOptions {
  /** Base URL including the version, e.g. `https://api.openai.com/v1`. */
  baseUrl: string;
  /** Sent as `Authorization: Bearer …`; omitted when empty (a local server, for example). */
  apiKey?: string;
  /** Field the upstream reads the output cap from. Default `max_tokens`. */
  maxTokensField?: "max_tokens" | "max_completion_tokens";
  fetch?: typeof fetch;
}

interface UpstreamBody {
  choices?: { message?: { content?: unknown }; finish_reason?: unknown }[];
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
}

const count = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined);

/**
 * Any upstream that speaks the OpenAI chat completions API: OpenAI itself,
 * and the many hosted and local servers that copy it. The key comes from the
 * service's environment and goes nowhere but this upstream.
 */
export class OpenAICompatibleProvider implements Provider {
  readonly id = "upstream";
  private readonly url: string;
  private readonly doFetch: typeof fetch;

  constructor(private readonly options: OpenAICompatibleOptions) {
    const base = new URL(options.baseUrl);
    if (base.protocol !== "https:" && base.protocol !== "http:")
      throw new Error("upstream URL must be http(s)");
    this.url = `${options.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    this.doFetch = options.fetch ?? fetch;
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    const body: Record<string, unknown> = {
      model: request.model,
      messages: request.messages,
      [this.options.maxTokensField ?? "max_tokens"]: request.maxTokens,
      stream: false,
      n: 1,
    };
    if (request.temperature !== undefined) body.temperature = request.temperature;
    if (request.topP !== undefined) body.top_p = request.topP;
    if (request.stop?.length) body.stop = request.stop;

    let res: Response;
    try {
      res = await this.doFetch(this.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
        signal: request.signal,
      });
    } catch {
      throw request.signal.aborted
        ? new ProviderError(504, "upstream_timeout")
        : new ProviderError(502, "upstream_unreachable");
    }
    if (!res.ok) {
      // The body is dropped unread: it can echo the prompt.
      await res.body?.cancel().catch(() => undefined);
      throw new ProviderError(502, `upstream_status_${res.status}`);
    }

    let parsed: UpstreamBody;
    try {
      parsed = (await res.json()) as UpstreamBody;
    } catch {
      throw request.signal.aborted
        ? new ProviderError(504, "upstream_timeout")
        : new ProviderError(502, "upstream_malformed");
    }
    const choice = parsed.choices?.[0];
    const content = choice?.message?.content;
    const promptTokens = count(parsed.usage?.prompt_tokens);
    const completionTokens = count(parsed.usage?.completion_tokens);
    if (typeof content !== "string" || promptTokens === undefined || completionTokens === undefined) {
      throw new ProviderError(502, "upstream_malformed");
    }
    return {
      content,
      finishReason: choice?.finish_reason === "length" ? "length" : "stop",
      usage: { promptTokens, completionTokens },
    };
  }
}
