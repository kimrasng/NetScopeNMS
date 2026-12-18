import { createServer } from "node:http";
import { describe, it, expect, vi, afterEach } from "vitest";
import { AIEngine, type AIProviderType } from "../index.js";
import { sanitizeErrorMessage, summarizeErrorBody } from "../errors.js";

function failWith(status: number, statusText: string, body: string) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status, statusText, text: async () => body }));
}
async function error(type: AIProviderType, extra: { baseUrl?: string } = {}) {
  const result = await new AIEngine({ type, apiKey: "sk-test-123456", baseUrl: extra.baseUrl ?? "https://gw.example.com", enabled: true }).testConnection();
  expect(result.ok).toBe(false);
  return result.error ?? "";
}

afterEach(() => vi.unstubAllGlobals());

describe("HTTP error messages", () => {
  it("extracts the OpenAI error message", async () => {
    failWith(401, "Unauthorized", JSON.stringify({ error: { message: "Incorrect API key provided", type: "invalid_request_error" } }));
    expect(await error("openai")).toBe("OpenAI API error: 401 Unauthorized - Incorrect API key provided");
  });

  it("extracts the Anthropic error message", async () => {
    failWith(400, "Bad Request", JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "max_tokens: required" } }));
    expect(await error("claude")).toBe("Claude API error: 400 Bad Request - max_tokens: required");
  });

  it("extracts the Gemini error message", async () => {
    failWith(403, "Forbidden", JSON.stringify({ error: { code: 403, message: "API key not valid.", status: "PERMISSION_DENIED" } }));
    expect(await error("gemini")).toBe("Gemini API error: 403 Forbidden - API key not valid.");
  });

  it("supports string error, message and detail fields", () => {
    expect(summarizeErrorBody('{"error":"bad model"}')).toBe("bad model");
    expect(summarizeErrorBody('{"message":"rate limited"}')).toBe("rate limited");
    expect(summarizeErrorBody('{"detail":[{"msg":"x","message":"field required"}]}')).toBe("field required");
    expect(summarizeErrorBody('{"detail":"Not authenticated"}')).toBe("Not authenticated");
  });

  it("reads Cloudflare-style errors arrays and nested inner errors", () => {
    expect(summarizeErrorBody('{"success":false,"errors":[{"code":10000,"message":"Authentication error"}],"messages":[],"result":null}')).toBe("Authentication error");
    expect(summarizeErrorBody('{"errors":["first problem","second"]}')).toBe("first problem");
    expect(summarizeErrorBody('{"error":{"code":"x","innererror":{"message":"deployment missing"}}}')).toBe("deployment missing");
  });

  it("strips and truncates HTML pages", async () => {
    const html = `<!DOCTYPE html><html><head><style>.a{color:red}</style><script>var x=1</script></head><body><h1>404</h1><p>This page could not be found.</p>${"<div>filler text</div>".repeat(300)}</body></html>`;
    failWith(404, "Not Found", html);
    const message = await error("claude");
    expect(message.startsWith("Claude API error: 404 Not Found - 404 This page could not be found.")).toBe(true);
    expect(message.endsWith("…")).toBe(true);
    expect(message.length).toBeLessThan(300);
    expect(message).not.toMatch(/[<>]|color:red|var x/);
  });

  it("omits the detail when the body is empty", async () => {
    failWith(502, "Bad Gateway", "");
    expect(await error("custom", { baseUrl: "https://gw.example.com/chat" })).toBe("Custom API error: 502 Bad Gateway");
  });

  it("masks the API key and URL secrets echoed by the upstream", async () => {
    failWith(401, "Unauthorized", JSON.stringify({ error: { message: "Bad key sk-test-123456 at https://u:pw@gw.example.com/v1?key=QSECRET123" } }));
    const message = await error("openai");
    expect(message).not.toMatch(/sk-test-123456|QSECRET123|u:pw/);
    expect(message).toContain("https://gw.example.com/v1");
  });

  it("reports a non-JSON success response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => { throw new SyntaxError("Unexpected token <"); } }));
    expect(await error("openai")).toBe("OpenAI API returned a response that is not valid JSON");
  });
});

describe("network error messages", () => {
  function reject(code: string) {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed", { cause: Object.assign(new Error(`connect ${code}`), { code }) })));
  }

  it.each([
    ["ECONNREFUSED", "connection refused (ECONNREFUSED)"],
    ["ENOTFOUND", "host not found (ENOTFOUND)"],
    ["ETIMEDOUT", "connection timed out (ETIMEDOUT)"],
    ["ECONNRESET", "connection reset by the server (ECONNRESET)"],
  ])("explains %s", async (code, text) => {
    reject(code);
    expect(await error("openai")).toBe(`OpenAI request failed: ${text}`);
  });

  it("uses the code of the first aggregated error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed", { cause: Object.assign(new Error("aggregate"), { errors: [{ code: "ECONNREFUSED" }] }) })));
    expect(await error("gemini")).toBe("Gemini request failed: connection refused (ECONNREFUSED)");
  });

  it("explains certificate errors", async () => {
    reject("DEPTH_ZERO_SELF_SIGNED_CERT");
    expect(await error("claude")).toMatch(/^Claude request failed: TLS certificate error \(DEPTH_ZERO_SELF_SIGNED_CERT\)/);
  });

  it("explains a base URL with embedded credentials", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Request cannot be constructed from a URL that includes credentials: http://u:p@h/x")));
    expect(await error("openai")).toBe("OpenAI request failed: the base URL must not contain a user name and password; use the API key field");
  });

  it("falls back to the cause message", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed", { cause: new Error("something odd") })));
    expect(await error("openai")).toBe("OpenAI request failed: fetch failed: something odd");
  });

  it("reports timeouts in seconds", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new DOMException("The operation was aborted due to timeout", "TimeoutError")));
    expect(await error("openai")).toBe("OpenAI request timed out after 60 s");
  });

  it("reports a real refused connection", async () => {
    const server = createServer();
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test address");
    await new Promise<void>(resolve => server.close(() => resolve()));
    vi.unstubAllGlobals();
    expect(await error("custom", { baseUrl: `http://127.0.0.1:${address.port}` })).toBe("Custom request failed: connection refused (ECONNREFUSED)");
  });
});

describe("sanitizeErrorMessage", () => {
  it("redacts URLs, passwords and secret values in any form", () => {
    const message = sanitizeErrorMessage("failed http://opuser:oppass@h:1/v1?key=QSECRET123&x=1, retry with oppass or QSECRET123", {
      apiKey: "sk-abcdef",
      baseUrl: "http://opuser:oppass@h:1/v1?key=QSECRET123&x=1",
    });
    expect(message).toBe("failed http://h:1/v1?x=1, retry with *** or ***");
  });
});
