import { describe, expect, it } from "vitest";
import { LocalModel } from "../src/providers/local.js";
import { OpenAICompatibleProvider } from "../src/providers/openai.js";
import { ProviderError, type CompletionRequest, type Provider } from "../src/providers/provider.js";

const request = (over: Partial<CompletionRequest> = {}): CompletionRequest => ({
  model: "m",
  messages: [
    { role: "system", content: "Be brief." },
    { role: "user", content: "How many calls an hour does 500 fUSD buy?" },
  ],
  maxTokens: 512,
  signal: new AbortController().signal,
  ...over,
});

/** Every provider must honour the same contract. */
function contract(name: string, make: () => Provider) {
  describe(`${name} meets the provider contract`, () => {
    it("answers with text, a finish reason and token counts", async () => {
      const out = await make().complete(request());
      expect(typeof out.content).toBe("string");
      expect(["stop", "length"]).toContain(out.finishReason);
      expect(out.usage.promptTokens).toBeGreaterThanOrEqual(0);
      expect(out.usage.completionTokens).toBeGreaterThanOrEqual(0);
    });

    it("never returns more completion tokens than maxTokens", async () => {
      const out = await make().complete(request({ maxTokens: 3 }));
      expect(out.usage.completionTokens).toBeLessThanOrEqual(3);
    });
  });
}

contract("LocalModel", () => new LocalModel());

/** A fake OpenAI-compatible upstream that obeys max_tokens by counting words. */
function fakeUpstream(seen: { url?: string; init?: RequestInit }[] = []): typeof fetch {
  return async (url, init) => {
    seen.push({ url: String(url), init: init ?? {} });
    const body = JSON.parse(String(init?.body)) as { max_tokens?: number; max_completion_tokens?: number };
    const cap = body.max_tokens ?? body.max_completion_tokens ?? 16;
    const words = "one two three four five six".split(" ").slice(0, cap);
    return new Response(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: words.join(" ") }, finish_reason: "stop" }],
        usage: { prompt_tokens: 21, completion_tokens: words.length },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
}

contract(
  "OpenAICompatibleProvider",
  () => new OpenAICompatibleProvider({ baseUrl: "https://upstream.test/v1", fetch: fakeUpstream() }),
);

describe("LocalModel", () => {
  it("is deterministic and reports what it received", async () => {
    const a = await new LocalModel().complete(request());
    const b = await new LocalModel().complete(request());
    expect(a).toEqual(b);
    expect(a.content).toContain("Received 2 message(s)");
    expect(a.content).toContain("How many calls an hour does 500 fUSD buy?");
    expect(a.finishReason).toBe("stop");
  });

  it("stops at maxTokens with finish reason length", async () => {
    const out = await new LocalModel().complete(request({ maxTokens: 4 }));
    expect(out.content.split(" ")).toHaveLength(4);
    expect(out.finishReason).toBe("length");
  });

  it("cuts at a stop sequence", async () => {
    const out = await new LocalModel().complete(request({ stop: ["Received"] }));
    expect(out.content).toBe("Local model answer. ");
  });
});

describe("OpenAICompatibleProvider", () => {
  it("sends the capped request with the key, and nothing it was not given", async () => {
    const seen: { url?: string; init?: RequestInit }[] = [];
    const p = new OpenAICompatibleProvider({
      baseUrl: "https://upstream.test/v1/",
      apiKey: "sk-test",
      fetch: fakeUpstream(seen),
    });
    const out = await p.complete(request({ model: "gpt-4o-mini", maxTokens: 2, temperature: 0.2 }));
    expect(out).toEqual({
      content: "one two",
      finishReason: "stop",
      usage: { promptTokens: 21, completionTokens: 2 },
    });
    expect(seen[0]!.url).toBe("https://upstream.test/v1/chat/completions");
    const headers = seen[0]!.init!.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer sk-test");
    expect(JSON.parse(String(seen[0]!.init!.body))).toEqual({
      model: "gpt-4o-mini",
      messages: request().messages,
      max_tokens: 2,
      stream: false,
      n: 1,
      temperature: 0.2,
    });
  });

  it("can name the cap max_completion_tokens and omit an empty key", async () => {
    const seen: { url?: string; init?: RequestInit }[] = [];
    const p = new OpenAICompatibleProvider({
      baseUrl: "http://127.0.0.1:1/v1",
      maxTokensField: "max_completion_tokens",
      fetch: fakeUpstream(seen),
    });
    await p.complete(request({ maxTokens: 5 }));
    expect(JSON.parse(String(seen[0]!.init!.body)).max_completion_tokens).toBe(5);
    expect((seen[0]!.init!.headers as Record<string, string>).authorization).toBeUndefined();
  });

  it("turns failures into fixed codes without the upstream's body", async () => {
    const leaky: typeof fetch = async () =>
      new Response(JSON.stringify({ error: "your prompt 'secret plans' was rejected" }), { status: 400 });
    const err = await new OpenAICompatibleProvider({ baseUrl: "https://u.test/v1", fetch: leaky })
      .complete(request())
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).status).toBe(502);
    expect((err as ProviderError).code).toBe("upstream_status_400");
    expect(String((err as Error).message)).not.toContain("secret");

    const down: typeof fetch = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(
      new OpenAICompatibleProvider({ baseUrl: "https://u.test/v1", fetch: down }).complete(request()),
    ).rejects.toMatchObject({ status: 502, code: "upstream_unreachable" });

    const malformed: typeof fetch = async () =>
      new Response(JSON.stringify({ choices: [] }), { status: 200 });
    await expect(
      new OpenAICompatibleProvider({ baseUrl: "https://u.test/v1", fetch: malformed }).complete(request()),
    ).rejects.toMatchObject({ code: "upstream_malformed" });
  });

  it("reports a timeout as 504", async () => {
    const slow: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    const ctl = new AbortController();
    const pending = new OpenAICompatibleProvider({ baseUrl: "https://u.test/v1", fetch: slow }).complete(
      request({ signal: ctl.signal }),
    );
    ctl.abort();
    await expect(pending).rejects.toMatchObject({ status: 504, code: "upstream_timeout" });
  });

  it("refuses a non-http base URL", () => {
    expect(() => new OpenAICompatibleProvider({ baseUrl: "file:///etc/passwd" })).toThrow(/http/);
  });
});
