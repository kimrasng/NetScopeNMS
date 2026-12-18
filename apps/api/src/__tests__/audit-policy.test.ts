import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import jwt from "@fastify/jwt";
import bcrypt from "bcryptjs";
import { createDb } from "@netpulse/shared";

const logAudit = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../routes/audit-logs.js", () => ({ logAudit }));

const { registerRequestPolicy } = await import("../services/request-policy.js");
const { authRoutes } = await import("../routes/auth.js");

let app: FastifyInstance;
let connection: ReturnType<typeof createDb>;

beforeEach(async () => {
  logAudit.mockClear();
  connection = createDb("postgresql://unused:unused@127.0.0.1:1/unused");
  const user = { id: "d39818bf-5095-4441-a5d2-1618b4f2a3f3", email: "admin@example.test", name: "Admin", role: "super_admin", authVersion: 0, enabled: true, passwordHash: await bcrypt.hash("secret-pass", 4) };
  vi.spyOn(connection.db.query.users, "findFirst").mockResolvedValue(user as never);
  vi.spyOn(connection.db, "update").mockReturnValue({ set: () => ({ where: async () => undefined }) } as never);
  app = Fastify();
  app.decorate("db", connection.db);
  await app.register(jwt, { secret: "unit-test-only-secret" });
  registerRequestPolicy(app);
  await app.register(authRoutes, { prefix: "/api/auth" });
  app.post("/api/rack-import/preview", async () => ({ ok: true }));
  app.post("/api/device-groups", async () => ({ ok: true }));
  await app.ready();
});
afterEach(async () => { await app.close(); await connection.client.end(); vi.restoreAllMocks(); });

describe("automatic audit policy", () => {
  it("skips read-only previews", async () => {
    const headers = { authorization: `Bearer ${app.jwt.sign({ id: "d39818bf-5095-4441-a5d2-1618b4f2a3f3", role: "super_admin", authVersion: 0 })}` };
    expect((await app.inject({ method: "POST", url: "/api/rack-import/preview", headers, payload: {} })).statusCode).toBe(200);
    expect(logAudit).not.toHaveBeenCalled();
    expect((await app.inject({ method: "POST", url: "/api/device-groups", headers, payload: {} })).statusCode).toBe(200);
    expect(logAudit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "post:/api/device-groups", resource: "device-groups" }), expect.anything());
  });

  it("attributes a successful login to the user", async () => {
    const response = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "admin@example.test", password: "secret-pass" } });
    expect(response.statusCode).toBe(200);
    expect(logAudit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "post:/api/auth/login", userId: "d39818bf-5095-4441-a5d2-1618b4f2a3f3" }), expect.anything());
  });
});
