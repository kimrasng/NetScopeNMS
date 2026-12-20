import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import jwt from "@fastify/jwt";
import bcrypt from "bcryptjs";
import { createDb, cables, devicePorts, type Database } from "@netpulse/shared";

const logAudit = vi.hoisted(() => vi.fn(async (_db: unknown, _entry: unknown, request?: { auditLogged?: boolean }) => {
  if (request) request.auditLogged = true;
  return { id: "audit-entry" };
}));
vi.mock("../routes/audit-logs.js", () => ({ logAudit }));

const { cableRoutes } = await import("../routes/cables.js");
const { registerRequestPolicy } = await import("../services/request-policy.js");

const USER_ID = "d39818bf-5095-4441-a5d2-1618b4f2a3f3";
const CABLE_1 = "11111111-1111-1111-1111-111111111111";
const CABLE_2 = "22222222-2222-2222-2222-222222222222";
const CABLE_MISSING = "33333333-3333-3333-3333-333333333333";
const PORT_A = portId(1);
const PORT_B = portId(2);
const PORT_C = portId(3);

function portId(index: number) {
  return `${"aaaaaaaa-aaaa-aaaa-aaaa-".padEnd(24, "0")}${String(index).padStart(12, "0")}`;
}

const cableRow = (id: string, portAId: string, portBId: string) => ({ id, portAId, portBId, status: "confirmed", notes: "old" });

// Mutable per-request state read by the mock implementations while the request runs.
const state: {
  user: { id: string; email: string; name: string; role: string; scope: string; allowedDeviceIds: string[]; allowedGroupIds: string[]; enabled: boolean };
  inScopeRows: unknown[];
  lockedCables: unknown[];
  portRows: unknown[];
  updateRows: unknown[];
} = {
  user: { id: USER_ID, email: "admin@example.test", name: "Admin", role: "super_admin", scope: "all", allowedDeviceIds: [], allowedGroupIds: [], enabled: true },
  inScopeRows: [{ id: "device-in-scope" }],
  lockedCables: [],
  portRows: [],
  updateRows: [],
};

const cablePair1 = cableRow(CABLE_1, PORT_A, PORT_B);
const cablePair2 = cableRow(CABLE_2, PORT_A, PORT_C);
const portRowsWithDevice = [{ id: PORT_A, deviceId: "device-in-scope", rackUnitId: null }, { id: PORT_B, deviceId: "device-in-scope", rackUnitId: null }, { id: PORT_C, deviceId: "device-in-scope", rackUnitId: null }];

let app: FastifyInstance;
let connection: ReturnType<typeof createDb>;
let db: Database;
let tx: { select: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };

beforeEach(async () => {
  logAudit.mockClear();
  state.user = { id: USER_ID, email: "admin@example.test", name: "Admin", role: "super_admin", scope: "all", allowedDeviceIds: [], allowedGroupIds: [], enabled: true };
  state.inScopeRows = [{ id: "device-in-scope" }];
  state.lockedCables = [cablePair1, cablePair2];
  state.portRows = portRowsWithDevice;
  state.updateRows = [cablePair1, cablePair2];

  connection = createDb("postgresql://unused:unused@127.0.0.1:1/unused");
  db = connection.db;
  vi.spyOn(db.query.users, "findFirst").mockImplementation(async () => ({ ...state.user, authVersion: 0, permittedDevices: null, passwordHash: await bcrypt.hash("secret-pass", 4) } as never));
  // Outer selects stand in for loadPrincipal and assertDeviceAccess.
  vi.spyOn(db, "select" as never).mockImplementation(() => ({
    from: () => ({
      where: () => ({
        limit: () => Promise.resolve(state.inScopeRows),
        then: (onFulfilled?: (value: unknown) => unknown) => Promise.resolve(state.inScopeRows).then(onFulfilled),
      }),
    }),
  }) as never);

  tx = {
    select: vi.fn(() => ({
      from: vi.fn((table: unknown) => table === cables
        ? { where: () => ({ orderBy: () => ({ for: () => Promise.resolve(state.lockedCables) }) }) }
        : { where: () => Promise.resolve(state.portRows) }),
    })),
    update: vi.fn(() => ({ set: vi.fn(() => ({ where: () => ({ returning: () => Promise.resolve(state.updateRows) }) })) })),
  };
  vi.spyOn(db, "transaction").mockImplementation(async (fn: (tx: unknown) => unknown) => fn(tx) as never);

  app = Fastify();
  app.decorate("db", db);
  await app.register(jwt, { secret: "unit-test-only-secret" });
  registerRequestPolicy(app);
  await app.register(cableRoutes, { prefix: "/api/cables" });
  await app.ready();
});
afterEach(async () => { await app.close(); await connection.client.end(); vi.restoreAllMocks(); });

const headers = (role = "super_admin") => ({ authorization: `Bearer ${app.jwt.sign({ id: USER_ID, role, authVersion: 0 })}` });
const batchPut = (payload: unknown, role = "super_admin") => app.inject({ method: "PUT", url: "/api/cables/notes/batch", headers: headers(role), payload });

describe("PUT /api/cables/notes/batch", () => {
  it("applies the memo atomically to the unique id set and logs one audit entry per updated cable", async () => {
    const response = await batchPut({ ids: [CABLE_1, CABLE_2, CABLE_1], notes: "check" });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body) as { data: Array<{ id: string; notes: string }> };
    expect(body.data.map(row => row.id)).toEqual([CABLE_1, CABLE_2]);
    expect(logAudit).toHaveBeenCalledTimes(2);
    const entries = logAudit.mock.calls.map(call => call[1] as { action: string; resourceId: string; details: { notes: string } });
    for (const entry of entries) { expect(entry.action).toBe("cable.update"); expect(entry.details).toEqual({ notes: "check" }); }
    expect(entries.map(entry => entry.resourceId)).toEqual([CABLE_1, CABLE_2]);
  });

  it("rejects the whole batch when one cable is missing", async () => {
    state.lockedCables = [cablePair1];
    const response = await batchPut({ ids: [CABLE_1, CABLE_MISSING], notes: "check" });
    expect(response.statusCode).toBe(404);
    expect(response.json().error).toBe("Cable not found");
    expect(tx.update).not.toHaveBeenCalled();
    expect(logAudit).not.toHaveBeenCalled();
  });

  it("keeps every cable untouched when a port end is outside the caller scope", async () => {
    state.user = { ...state.user, scope: "restricted" };
    state.inScopeRows = [];
    state.lockedCables = [cablePair1];
    const response = await batchPut({ ids: [CABLE_1], notes: "check" });
    expect(response.statusCode).toBe(404);
    expect(response.json().error).toBe("Device not found or access denied");
    expect(tx.update).not.toHaveBeenCalled();
    expect(logAudit).not.toHaveBeenCalled();
  });

  it("requires the operator role and above", async () => {
    state.user = { ...state.user, role: "viewer" };
    const response = await batchPut({ ids: [CABLE_1], notes: "x" }, "viewer");
    expect(response.statusCode).toBe(403);
    expect(tx.update).not.toHaveBeenCalled();
    expect(logAudit).not.toHaveBeenCalled();
  });

  it("rejects invalid payloads before any change", async () => {
    const oversized = await batchPut({ ids: Array.from({ length: 501 }, () => CABLE_1), notes: "check" });
    expect(oversized.statusCode).toBe(400);
    const malformed = await batchPut({ ids: ["not-a-uuid"], notes: "check" });
    expect(malformed.statusCode).toBe(400);
    const missingNotes = await batchPut({ ids: [CABLE_1] });
    expect(missingNotes.statusCode).toBe(400);
    expect(tx.update).not.toHaveBeenCalled();
    expect(logAudit).not.toHaveBeenCalled();
  });

  it("clears notes when notes is explicitly null", async () => {
    state.lockedCables = [cablePair1];
    state.updateRows = [cablePair1];
    const response = await batchPut({ ids: [CABLE_1], notes: null });
    expect(response.statusCode).toBe(200);
    expect(logAudit).toHaveBeenCalledTimes(1);
    const entry = logAudit.mock.calls[0][1] as { details: { notes: string | null } };
    expect(entry.details.notes).toBeNull();
  });

  it("refuses to apply a partial update when a cable disappears mid-transaction", async () => {
    state.updateRows = [cablePair1]; // update reports fewer rows than requested ids
    const response = await batchPut({ ids: [CABLE_1, CABLE_2], notes: "check" });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe("Cable changed during update, retry");
    expect(logAudit).not.toHaveBeenCalled();
  });
});
