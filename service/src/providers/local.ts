import { createHash } from "node:crypto";
import type { CompletionRequest, CompletionResult, Provider } from "./provider.js";

const words = (s: string) => s.split(/\s+/).filter(Boolean);

/**
 * A deterministic stand-in for a model, for tests and demonstrations. It is
 * not a language model: it reports what it received (message count, bytes,
 * the last user message's words and a digest of the conversation) so the
 * whole paid, sealed round trip can be checked without paying any upstream.
 * The same messages always give the same answer. Tokens are counted as
 * whitespace-separated words.
 */
export class LocalModel implements Provider {
  readonly id = "local";

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    if (request.signal.aborted) throw request.signal.reason;
    const transcript = request.messages.map((m) => `${m.role}: ${m.content}`).join("\n");
    const digest = createHash("sha256").update(transcript).digest("hex").slice(0, 16);
    const lastUser = [...request.messages].reverse().find((m) => m.role === "user")?.content ?? "";
    const bytes = new TextEncoder().encode(transcript).length;
    const full = words(
      `Local model answer. Received ${request.messages.length} message(s), ${bytes} bytes, ` +
        `conversation digest ${digest}. Your last message had ${words(lastUser).length} word(s): ${lastUser}`,
    );
    const kept = full.slice(0, request.maxTokens);
    let content = kept.join(" ");
    let finishReason: CompletionResult["finishReason"] = kept.length < full.length ? "length" : "stop";
    for (const s of request.stop ?? []) {
      const at = s ? content.indexOf(s) : -1;
      if (at >= 0) {
        content = content.slice(0, at);
        finishReason = "stop";
      }
    }
    return {
      content,
      finishReason,
      usage: {
        promptTokens: request.messages.reduce((n, m) => n + words(m.content).length, 0),
        completionTokens: words(content).length,
      },
    };
  }
}
