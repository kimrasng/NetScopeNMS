import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import Fastify from "fastify";

vi.mock("../middleware/auth.js", () => ({
  authenticate: async () => undefined,
  requireRole: () => async () => undefined,
}));

interface ProviderRow { id: string; type: "openai" | "claude" | "gemini" | "custom"; apiKey: string; model: string | null; baseUrl: string | null }

async function buildApp(provider: ProviderRow | undefined) {
  const app = Fastify();
  app.decorate("db", { query: { aiProviders: { findFirst: async () => provider } } });
  const { aiRoutes } = await import("../routes/ai.js");
  await app.register(aiRoutes, { prefix: "/api/ai" });
  return app;
}

const ID = "11111111-1111-4111-8111-111111111111";

describe("POST /api/ai/providers/:id/test", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("includes the resolved URL without secrets when the provider fails", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404, text: async () => "not found sk-secret-123456" });
    const app = await buildApp({ id: ID, type: "openai", apiKey: "sk-secret-123456", model: null, baseUrl: "https://gw.example.com/v1?api-version=1&key=abc&token=def" });
    const res = await app.inject({ method: "POST", url: `/api/ai/providers/${ID}/test` });
    expect(res.statusCode).toBe(502);
    const body = res.json<{ ok: boolean; error: string; endpoint: string }>();
    expect(body.ok).toBe(false);
    expect(body.endpoint).toBe("https://gw.example.com/v1/chat/completions?api-version=1");
    expect(body.error).toContain("OpenAI API error: 404");
    expect(body.error).toContain("(endpoint: https://gw.example.com/v1/chat/completions?api-version=1)");
    expect(res.body).not.toContain("sk-secret-123456");
    expect(res.body).not.toContain("abc");
    expect(res.body).not.toContain("def");
    expect(fetchMock.mock.calls[0][0]).toContain("key=abc");
  });

  it("shows the official URL for network errors without a base URL", async () => {
    fetchMock.mockRejectedValueOnce(new Error("fetch failed"));
    const app = await buildApp({ id: ID, type: "claude", apiKey: "k-1234567", model: null, baseUrl: null });
    const res = await app.inject({ method: "POST", url: `/api/ai/providers/${ID}/test` });
    expect(res.statusCode).toBe(502);
    expect(res.json<{ error: string }>().error).toBe("fetch failed (endpoint: https://api.anthropic.com/v1/messages)");
  });

  it("returns the plain result on success", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: "OK" }] } }] }) });
    const app = await buildApp({ id: ID, type: "gemini", apiKey: "k-1234567", model: "gemini-2.0-flash", baseUrl: "https://proxy.example.com" });
    const res = await app.inject({ method: "POST", url: `/api/ai/providers/${ID}/test` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, model: "gemini-2.0-flash" });
    expect(fetchMock.mock.calls[0][0]).toBe("https://proxy.example.com/v1beta/models/gemini-2.0-flash:generateContent");
  });

  it("returns 404 for an unknown provider", async () => {
    const app = await buildApp(undefined);
    expect((await app.inject({ method: "POST", url: `/api/ai/providers/${ID}/test` })).statusCode).toBe(404);
  });
});
