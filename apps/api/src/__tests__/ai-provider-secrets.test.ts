import { describe, it, expect, vi } from "vitest";
import Fastify from "fastify";

vi.mock("../middleware/auth.js", () => ({
  authenticate: async (request: { headers: Record<string, string | string[] | undefined>; userRole?: string }) => { request.userRole = String(request.headers["x-role"] ?? "viewer"); },
  requireRole: () => async () => undefined,
}));

const ID = "11111111-1111-4111-8111-111111111111";
const row = { id: ID, name: "gw", type: "openai", model: null, baseUrl: "http://user:pw@127.0.0.1:1/v1?api-version=1&key=TOPSECRET9&sig=abc123", enabled: true, isDefault: false, createdAt: new Date("2026-01-01") };

async function buildApp() {
  const sets: Record<string, unknown>[] = [];
  const app = Fastify();
  app.decorate("db", {
    select: () => ({ from: () => ({ orderBy: async () => [row] }) }),
    query: { aiProviders: { findFirst: async () => ({ ...row, baseUrl: "http://127.0.0.1:1/v1?api-version=1&key=TOPSECRET9" }) } },
    update: () => ({ set: (values: Record<string, unknown>) => { sets.push(values); return { where: async () => undefined }; } }),
    insert: () => ({ values: (values: Record<string, unknown>) => ({ returning: async () => [{ ...row, ...values }] }) }),
  });
  const { registerRequestPolicy } = await import("../services/request-policy.js");
  registerRequestPolicy(app);
  const { aiRoutes } = await import("../routes/ai.js");
  await app.register(aiRoutes, { prefix: "/api/ai" });
  return { app, sets };
}

describe("provider list visibility", () => {
  it("gives non-admin users no base URL", async () => {
    const { app } = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/ai/providers", headers: { "x-role": "operator" } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ id: ID, name: "gw", type: "openai", model: null, enabled: true, isDefault: false, hasBaseUrl: true }]);
    for (const secret of ["TOPSECRET9", "abc123", "pw", "baseUrl\""]) expect(res.body).not.toContain(secret);
  });

  it("masks query secrets and userinfo for admins", async () => {
    const { app } = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/ai/providers", headers: { "x-role": "admin" } });
    const [provider] = res.json<Array<{ baseUrl: string; baseUrlHasSecrets: boolean; baseUrlHasCredentials: boolean }>>();
    expect(provider.baseUrl).toBe("http://127.0.0.1:1/v1?api-version=1&key=***&sig=***");
    expect(provider.baseUrlHasSecrets).toBe(true);
    expect(provider.baseUrlHasCredentials).toBe(true);
    expect(res.body).not.toContain("TOPSECRET9");
    expect(res.body).not.toContain("pw@");
  });
});

describe("provider writes", () => {
  it("keeps stored secrets when masked placeholders are submitted", async () => {
    const { app, sets } = await buildApp();
    const res = await app.inject({ method: "PUT", url: `/api/ai/providers/${ID}`, payload: { name: "renamed", baseUrl: "http://127.0.0.1:1/v1?api-version=1&key=***" } });
    expect(res.statusCode).toBe(200);
    expect(sets[0].baseUrl).toBe("http://127.0.0.1:1/v1?api-version=1&key=TOPSECRET9");
  });

  it("replaces secrets when a new value is typed", async () => {
    const { app, sets } = await buildApp();
    await app.inject({ method: "PUT", url: `/api/ai/providers/${ID}`, payload: { baseUrl: "http://127.0.0.1:1/v1?key=NEWVALUE1" } });
    expect(sets[0].baseUrl).toBe("http://127.0.0.1:1/v1?key=NEWVALUE1");
  });

  it("does not return the API key or raw secrets when creating", async () => {
    const { app } = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/ai/providers", payload: { name: "p", type: "openai", apiKey: "sk-secret-1", baseUrl: "http://127.0.0.1:1/v1?key=TOPSECRET9" } });
    expect(res.statusCode).toBe(201);
    expect(res.body).not.toContain("sk-secret-1");
    expect(res.body).not.toContain("TOPSECRET9");
  });

  it.each(["ftp://127.0.0.1/v1", "file:///etc/passwd"])("rejects %s", async (baseUrl) => {
    const { app } = await buildApp();
    const create = await app.inject({ method: "POST", url: "/api/ai/providers", payload: { name: "p", type: "openai", apiKey: "k", baseUrl } });
    expect(create.statusCode).toBe(400);
    expect(create.body).toContain("Enter an HTTP or HTTPS URL.");
    const update = await app.inject({ method: "PUT", url: `/api/ai/providers/${ID}`, payload: { baseUrl } });
    expect(update.statusCode).toBe(400);
  });
});
