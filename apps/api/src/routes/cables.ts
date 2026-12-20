import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { and, asc, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { cables, cableSuggestionRuns, devicePorts, devices, interfaces, racks, rackUnits } from "@netpulse/shared";
import { generateCableSuggestions } from "../services/cable-suggestions.js";
import { summarizeRun } from "../services/cable-suggestion-runs.js";
import { config } from "../config.js";
import { authenticate, requireRole } from "../middleware/auth.js";
import { assertDeviceAccess, deviceScope, HttpError } from "../services/access.js";
import { bodySchema } from "../services/contracts.js";
import { pagination, pageResult } from "../services/validation.js";
import { traceCablePath } from "../services/racks.js";
import { loadTraceData } from "../services/cable-trace.js";
import { assertRackVisible, visibleRackIds } from "../services/rack-access.js";
import { logAudit } from "./audit-logs.js";

const cableFields = {
  cableType: z.string().max(30).nullable().optional(),
  lengthMeters: z.number().positive().max(10000).nullable().optional(),
  color: z.string().max(30).nullable().optional(),
  labelId: z.string().max(100).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
};
const cableCreateSchema = z.object({ portAId: z.string().uuid(), portBId: z.string().uuid(), ...cableFields })
  .refine(cable => cable.portAId !== cable.portBId, "A cable needs two different ports");
const cableUpdateSchema = z.object(cableFields);
const cableNotesBatchSchema = z.object({
  ids: z.array(z.string().uuid()).min(1, "Select at least one cable").max(500, "Select at most 500 cables"),
  // notes is required: a string applies the same memo, null explicitly clears it.
  notes: z.string().max(2000).nullable(),
});
const portCreateSchema = z.object({
  deviceId: z.string().uuid().optional(),
  rackUnitId: z.string().uuid().optional(),
  name: z.string().min(1).max(255),
  label: z.string().max(255).nullable().optional(),
  portType: z.string().min(1).max(30).default("rj45"),
  side: z.enum(["front", "rear"]).nullable().optional(),
  speedMbps: z.number().int().positive().nullable().optional(),
}).refine(port => Boolean(port.deviceId) !== Boolean(port.rackUnitId), "Provide exactly one of deviceId or rackUnitId");
const portQuerySchema = z.object({ deviceId: z.string().uuid().optional(), rackUnitId: z.string().uuid().optional() });
const listQuerySchema = z.object({ status: z.enum(["confirmed", "suggested", "rejected"]).optional(), deviceId: z.string().uuid().optional() });

type Tx = Parameters<Parameters<FastifyInstance["db"]["transaction"]>[0]>[0];
type Db = FastifyInstance["db"];

function requireFullScope(request: FastifyRequest) {
  if (request.userScope !== "all") throw new HttpError(403, "Full scope required");
}

function portVisible(request: FastifyRequest, column: Parameters<typeof deviceScope>[1]): SQL {
  return or(isNull(column as never), deviceScope(request, column))!;
}

interface PortDetail {
  id: string; name: string; label: string | null; portType: string; side: string | null; pairedPortId: string | null;
  deviceId: string | null; deviceName: string | null; deviceStatus: string | null;
  rackUnitId: string | null; unitKind: string | null; unitLabel: string | null; startUnit: number | null; heightUnits: number | null;
  rackId: string | null; rackName: string | null;
}

type VisiblePortDetail = PortDetail & { rackHidden: boolean };

async function loadPortDetails(db: Db | Tx, request: FastifyRequest, ids: string[]): Promise<Map<string, VisiblePortDetail>> {
  if (ids.length === 0) return new Map<string, VisiblePortDetail>();
  const rows = await db.select({
    id: devicePorts.id, name: devicePorts.name, label: devicePorts.label, portType: devicePorts.portType, side: devicePorts.side,
    pairedPortId: devicePorts.pairedPortId, deviceId: devicePorts.deviceId, deviceName: devices.name, deviceStatus: devices.status,
    rackUnitId: rackUnits.id, unitKind: rackUnits.kind, unitLabel: rackUnits.label, startUnit: rackUnits.startUnit, heightUnits: rackUnits.heightUnits,
    rackId: racks.id, rackName: racks.name,
  }).from(devicePorts)
    .leftJoin(devices, eq(devices.id, devicePorts.deviceId))
    .leftJoin(rackUnits, or(eq(rackUnits.id, devicePorts.rackUnitId), eq(rackUnits.deviceId, devicePorts.deviceId)))
    .leftJoin(racks, eq(racks.id, rackUnits.rackId))
    .where(inArray(devicePorts.id, ids));
  const visible = await visibleRackIds(db as Db, request, rows.flatMap(row => (row.rackId ? [row.rackId] : [])));
  const details = new Map<string, VisiblePortDetail>();
  for (const row of rows) {
    const hidden = Boolean(row.rackId) && !visible.has(row.rackId!);
    details.set(row.id, hidden
      ? { ...row, rackHidden: true, unitLabel: null, startUnit: null, heightUnits: null, rackUnitId: null, rackId: null, rackName: null }
      : { ...row, rackHidden: false });
  }
  return details;
}

async function assertPortAccess(request: FastifyRequest, port: { deviceId: string | null; rackUnitId?: string | null }) {
  if (port.deviceId) await assertDeviceAccess(request, port.deviceId);
  else if (port.rackUnitId && request.userDeviceIds !== null) {
    const [unit] = await request.server.db.select({ rackId: rackUnits.rackId }).from(rackUnits).where(eq(rackUnits.id, port.rackUnitId));
    if (!unit) throw new HttpError(404, "Port not found");
    await assertRackVisible(request, unit.rackId);
  }
}

async function assertPortsFree(tx: Tx, portIds: string[], ignoreCableId?: string) {
  const busy = await tx.select({ id: cables.id }).from(cables)
    .where(and(eq(cables.status, "confirmed"), or(inArray(cables.portAId, portIds), inArray(cables.portBId, portIds))));
  if (busy.some(cable => cable.id !== ignoreCableId)) throw new HttpError(409, "A port is already connected by another cable");
}

async function lockPorts(tx: Tx, portIds: string[]) {
  const rows = await tx.select().from(devicePorts).where(inArray(devicePorts.id, portIds)).for("update");
  if (rows.length !== new Set(portIds).size) throw new HttpError(404, "Port not found");
  return rows;
}

export async function cableRoutes(app: FastifyInstance) {
  // ─── Ports ──────────────────────────────────────────
  app.get("/ports", { preHandler: [authenticate] }, async request => {
    const query = portQuerySchema.parse(request.query);
    if (!query.deviceId && !query.rackUnitId) throw new HttpError(400, "deviceId or rackUnitId is required");
    if (query.rackUnitId) await assertPortAccess(request, { deviceId: null, rackUnitId: query.rackUnitId });
    const rows = await app.db.select().from(devicePorts)
      .where(and(query.deviceId ? eq(devicePorts.deviceId, query.deviceId) : undefined, query.rackUnitId ? eq(devicePorts.rackUnitId, query.rackUnitId) : undefined, portVisible(request, devicePorts.deviceId)))
      .orderBy(asc(devicePorts.side), asc(sql`length(${devicePorts.name})`), asc(devicePorts.name));
    const portIds = rows.map(port => port.id);
    const connected = portIds.length === 0 ? [] : await app.db.select().from(cables).where(and(inArray(cables.status, ["confirmed", "suggested"]), or(inArray(cables.portAId, portIds), inArray(cables.portBId, portIds))));
    const peerIds = connected.map(cable => (portIds.includes(cable.portAId) ? cable.portBId : cable.portAId));
    const peers = await loadPortDetails(app.db, request, peerIds);
    const allowed = request.userDeviceIds === null ? null : new Set(request.userDeviceIds);
    const data = rows.map(port => {
      const cable = connected.filter(item => item.portAId === port.id || item.portBId === port.id).sort(item => (item.status === "confirmed" ? -1 : 1))[0];
      const peerId = cable ? (cable.portAId === port.id ? cable.portBId : cable.portAId) : null;
      const peer = peerId ? peers.get(peerId) : undefined;
      const hidden = peer && ((peer.deviceId && allowed && !allowed.has(peer.deviceId)) || peer.rackHidden);
      return { ...port, cable: cable ?? null, peer: peer && !hidden ? peer : null, peerRestricted: Boolean(hidden) };
    });
    return { data };
  });

  app.post("/ports", { schema: bodySchema(portCreateSchema), preHandler: [requireRole("super_admin", "admin", "operator")] }, async (request, reply) => {
    requireFullScope(request);
    const body = portCreateSchema.parse(request.body);
    if (body.deviceId) await assertDeviceAccess(request, body.deviceId);
    if (body.rackUnitId) {
      const [unit] = await app.db.select({ id: rackUnits.id }).from(rackUnits).where(eq(rackUnits.id, body.rackUnitId));
      if (!unit) throw new HttpError(404, "Rack unit not found");
    }
    const [port] = await app.db.insert(devicePorts).values(body).returning();
    await logAudit(app.db, { userId: request.userId, action: "port.create", resource: "device_port", resourceId: port.id, details: body, ipAddress: request.ip }, request);
    return reply.code(201).send(port);
  });

  app.delete("/ports/:id", { preHandler: [requireRole("super_admin", "admin", "operator")] }, async request => {
    requireFullScope(request);
    const { id } = request.params as { id: string };
    const [port] = await app.db.delete(devicePorts).where(eq(devicePorts.id, id)).returning();
    if (!port) throw new HttpError(404, "Port not found");
    await logAudit(app.db, { userId: request.userId, action: "port.delete", resource: "device_port", resourceId: id, ipAddress: request.ip }, request);
    return { ok: true };
  });

  app.post("/devices/:deviceId/ports/sync-interfaces", { preHandler: [requireRole("super_admin", "admin", "operator")] }, async (request, reply) => {
    requireFullScope(request);
    const { deviceId } = request.params as { deviceId: string };
    await assertDeviceAccess(request, deviceId);
    const created = await app.db.transaction(async tx => {
      const [ifaces, ports] = await Promise.all([
        tx.select().from(interfaces).where(eq(interfaces.deviceId, deviceId)),
        tx.select().from(devicePorts).where(eq(devicePorts.deviceId, deviceId)),
      ]);
      const byName = new Map(ports.map(port => [port.name, port]));
      let count = 0;
      for (const iface of ifaces) {
        const existing = byName.get(iface.name);
        if (existing) {
          if (existing.interfaceId !== iface.id) await tx.update(devicePorts).set({ interfaceId: iface.id }).where(eq(devicePorts.id, existing.id));
          continue;
        }
        await tx.insert(devicePorts).values({ deviceId, interfaceId: iface.id, name: iface.name, label: iface.alias || null, speedMbps: iface.speed ? Math.round(iface.speed / 1_000_000) : null });
        count += 1;
      }
      return count;
    });
    await logAudit(app.db, { userId: request.userId, action: "port.sync_interfaces", resource: "device", resourceId: deviceId, details: { created }, ipAddress: request.ip }, request);
    return reply.code(201).send({ created });
  });

  // ─── Cables ─────────────────────────────────────────
  app.get("/", { preHandler: [authenticate] }, async request => {
    const { page, limit, offset } = pagination(request.query);
    const query = listQuerySchema.parse(request.query);
    const portA = alias(devicePorts, "port_a");
    const portB = alias(devicePorts, "port_b");
    const where = and(
      query.status ? eq(cables.status, query.status) : inArray(cables.status, ["confirmed", "suggested"]),
      query.deviceId ? or(eq(portA.deviceId, query.deviceId), eq(portB.deviceId, query.deviceId)) : undefined,
      portVisible(request, portA.deviceId), portVisible(request, portB.deviceId),
    );
    const [rows, [count]] = await Promise.all([
      app.db.select({ cable: cables }).from(cables).innerJoin(portA, eq(portA.id, cables.portAId)).innerJoin(portB, eq(portB.id, cables.portBId)).where(where).orderBy(cables.status, sql`${cables.createdAt} desc`).limit(limit).offset(offset),
      app.db.select({ total: sql<number>`count(*)` }).from(cables).innerJoin(portA, eq(portA.id, cables.portAId)).innerJoin(portB, eq(portB.id, cables.portBId)).where(where),
    ]);
    const details = await loadPortDetails(app.db, request, rows.flatMap(row => [row.cable.portAId, row.cable.portBId]));
    const shown = (id: string) => { const detail = details.get(id); return detail && !detail.rackHidden ? detail : null; };
    const data = rows.map(({ cable }) => ({ ...cable, portA: shown(cable.portAId), portB: shown(cable.portBId) }));
    return pageResult(data, page, limit, Number(count.total));
  });

  app.post("/", { schema: bodySchema(cableCreateSchema), preHandler: [requireRole("super_admin", "admin", "operator")] }, async (request, reply) => {
    const body = cableCreateSchema.parse(request.body);
    const cable = await app.db.transaction(async tx => {
      const ports = await lockPorts(tx, [body.portAId, body.portBId]);
      for (const port of ports) await assertPortAccess(request, port);
      await assertPortsFree(tx, [body.portAId, body.portBId]);
      const pairs = and(or(and(eq(cables.portAId, body.portAId), eq(cables.portBId, body.portBId)), and(eq(cables.portAId, body.portBId), eq(cables.portBId, body.portAId))), eq(cables.status, "suggested"));
      await tx.delete(cables).where(and(eq(cables.status, "suggested"), or(inArray(cables.portAId, [body.portAId, body.portBId]), inArray(cables.portBId, [body.portAId, body.portBId])), sql`not (${pairs})`));
      const [promoted] = await tx.update(cables).set({ ...body, status: "confirmed", updatedAt: new Date() }).where(pairs).returning();
      if (promoted) return promoted;
      const [created] = await tx.insert(cables).values({ ...body, status: "confirmed", source: "manual" }).returning();
      return created;
    });
    await logAudit(app.db, { userId: request.userId, action: "cable.create", resource: "cable", resourceId: cable.id, details: body, ipAddress: request.ip }, request);
    return reply.code(201).send(cable);
  });

  app.put("/:id", { schema: bodySchema(cableUpdateSchema), preHandler: [requireRole("super_admin", "admin", "operator")] }, async request => {
    const { id } = request.params as { id: string };
    const body = cableUpdateSchema.parse(request.body);
    const cable = await app.db.transaction(async tx => {
      const [current] = await tx.select().from(cables).where(eq(cables.id, id));
      if (!current) throw new HttpError(404, "Cable not found");
      const ports = await tx.select().from(devicePorts).where(inArray(devicePorts.id, [current.portAId, current.portBId]));
      for (const port of ports) await assertPortAccess(request, port);
      const [updated] = await tx.update(cables).set({ ...body, updatedAt: new Date() }).where(eq(cables.id, id)).returning();
      return updated;
    });
    await logAudit(app.db, { userId: request.userId, action: "cable.update", resource: "cable", resourceId: id, details: body, ipAddress: request.ip }, request);
    return cable;
  });

  // Rewrites the same notes field that PUT /:id stores, for the whole selection
  // in one atomic step. Everything is validated up front so a failure leaves the
  // stored cables untouched and never applies a partial set.
  app.put("/notes/batch", { schema: bodySchema(cableNotesBatchSchema), preHandler: [requireRole("super_admin", "admin", "operator")] }, async request => {
    const body = cableNotesBatchSchema.parse(request.body);
    // AJV coercion is disabled (`coerceTypes: false` in index.ts), so the body
    // gate passes explicit null and "" through unchanged; both normalize to
    // SQL NULL here: applying "" and clearing are the same stored value.
    const notes = body.notes === "" ? null : body.notes;
    const ids = [...new Set(body.ids)].sort();
    const updated = await app.db.transaction(async tx => {
      const current = await tx.select().from(cables).where(inArray(cables.id, ids)).orderBy(cables.id).for("update");
      if (current.length !== ids.length) throw new HttpError(404, "Cable not found");
      const ports = await tx.select().from(devicePorts).where(inArray(devicePorts.id, [...new Set(current.flatMap(cable => [cable.portAId, cable.portBId]))]));
      for (const port of ports) await assertPortAccess(request, port);
      const rows = await tx.update(cables).set({ notes, updatedAt: new Date() }).where(inArray(cables.id, ids)).returning();
      if (rows.length !== ids.length) throw new HttpError(409, "Cable changed during update, retry");
      for (const row of rows) {
        await logAudit(tx, { userId: request.userId, action: "cable.update", resource: "cable", resourceId: row.id, details: { notes }, ipAddress: request.ip }, request);
      }
      return rows;
    });
    return { data: updated };
  });

  app.delete("/:id", { preHandler: [requireRole("super_admin", "admin", "operator")] }, async request => {
    const { id } = request.params as { id: string };
    await app.db.transaction(async tx => {
      const [current] = await tx.select().from(cables).where(eq(cables.id, id));
      if (!current) throw new HttpError(404, "Cable not found");
      const ports = await tx.select().from(devicePorts).where(inArray(devicePorts.id, [current.portAId, current.portBId]));
      for (const port of ports) await assertPortAccess(request, port);
      await tx.delete(cables).where(eq(cables.id, id));
    });
    await logAudit(app.db, { userId: request.userId, action: "cable.delete", resource: "cable", resourceId: id, ipAddress: request.ip }, request);
    return { ok: true };
  });

  app.post("/:id/approve", { preHandler: [requireRole("super_admin", "admin", "operator")] }, async request => {
    const { id } = request.params as { id: string };
    const cable = await app.db.transaction(async tx => {
      const [current] = await tx.select().from(cables).where(eq(cables.id, id));
      if (!current) throw new HttpError(404, "Cable not found");
      if (current.status !== "suggested") throw new HttpError(409, "Cable is not a suggestion");
      const ports = await lockPorts(tx, [current.portAId, current.portBId]);
      for (const port of ports) await assertPortAccess(request, port);
      await assertPortsFree(tx, [current.portAId, current.portBId], id);
      await tx.delete(cables).where(and(eq(cables.status, "suggested"), sql`${cables.id} <> ${id}`, or(inArray(cables.portAId, [current.portAId, current.portBId]), inArray(cables.portBId, [current.portAId, current.portBId]))));
      const [updated] = await tx.update(cables).set({ status: "confirmed", updatedAt: new Date() }).where(eq(cables.id, id)).returning();
      return updated;
    });
    await logAudit(app.db, { userId: request.userId, action: "cable.approve", resource: "cable", resourceId: id, ipAddress: request.ip }, request);
    return cable;
  });

  app.post("/:id/reject", { preHandler: [requireRole("super_admin", "admin", "operator")] }, async request => {
    const { id } = request.params as { id: string };
    await app.db.transaction(async tx => {
      const [current] = await tx.select().from(cables).where(eq(cables.id, id));
      if (!current) throw new HttpError(404, "Cable not found");
      if (current.status !== "suggested") throw new HttpError(409, "Cable is not a suggestion");
      const ports = await tx.select().from(devicePorts).where(inArray(devicePorts.id, [current.portAId, current.portBId]));
      for (const port of ports) await assertPortAccess(request, port);
      if (current.source === "lldp" || current.source === "lldp_inferred") await tx.update(cables).set({ status: "rejected", updatedAt: new Date() }).where(eq(cables.id, id));
      else await tx.delete(cables).where(eq(cables.id, id));
    });
    await logAudit(app.db, { userId: request.userId, action: "cable.reject", resource: "cable", resourceId: id, ipAddress: request.ip }, request);
    return { ok: true };
  });

  // ─── LLDP suggestions ───────────────────────────────
  app.post("/suggestions/generate", { preHandler: [requireRole("super_admin", "admin", "operator")] }, async (request, reply) => {
    requireFullScope(request);
    const result = await generateCableSuggestions(app.db, { trigger: "manual", userId: request.userId, maxAgeDays: config.cableSuggestionMaxAgeDays });
    await logAudit(app.db, { userId: request.userId, action: "cable.suggest", resource: "cable", details: { runId: result.runId, edges: result.edges, created: result.created, removed: result.removed, conflicts: result.conflicts.length, unmatched: result.unmatched.length }, ipAddress: request.ip }, request);
    return reply.code(201).send(result);
  });

  app.get("/suggestion-runs", { preHandler: [authenticate] }, async request => {
    const { page, limit, offset } = pagination(request.query);
    const [rows, [count]] = await Promise.all([
      app.db.select().from(cableSuggestionRuns).orderBy(desc(cableSuggestionRuns.createdAt)).limit(limit).offset(offset),
      app.db.select({ total: sql<number>`count(*)` }).from(cableSuggestionRuns),
    ]);
    return pageResult(rows.map(row => summarizeRun(row, request.userDeviceIds ?? null, request.userRole).summary), page, limit, Number(count.total));
  });

  app.get("/suggestion-runs/latest", { preHandler: [authenticate] }, async request => {
    const [row] = await app.db.select().from(cableSuggestionRuns).orderBy(desc(cableSuggestionRuns.createdAt)).limit(1);
    if (!row) return { data: null };
    const { summary, conflicts, unmatched } = summarizeRun(row, request.userDeviceIds ?? null, request.userRole);
    return { data: { ...summary, conflicts, unmatched } };
  });

  app.get("/suggestion-runs/:id", { preHandler: [authenticate] }, async request => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const [row] = await app.db.select().from(cableSuggestionRuns).where(eq(cableSuggestionRuns.id, id));
    if (!row) throw new HttpError(404, "Run not found");
    const { summary, conflicts, unmatched } = summarizeRun(row, request.userDeviceIds ?? null, request.userRole);
    return { ...summary, conflicts, unmatched };
  });

  // ─── Path trace ─────────────────────────────────────
  app.get("/trace/:portId", { preHandler: [authenticate] }, async request => {
    const { portId } = request.params as { portId: string };
    const [start] = await app.db.select({ id: devicePorts.id, deviceId: devicePorts.deviceId }).from(devicePorts).where(eq(devicePorts.id, portId));
    if (!start) throw new HttpError(404, "Port not found");
    if (start.deviceId) await assertDeviceAccess(request, start.deviceId);

    const data = await loadTraceData(app.db, portId);
    const trace = traceCablePath(portId, data.ports, data.cables);
    const details = await loadPortDetails(app.db, request, trace.hops.map(hop => hop.portId));
    const allowed = request.userDeviceIds === null ? null : new Set(request.userDeviceIds);
    const hops = trace.hops.map(hop => {
      const detail = details.get(hop.portId) ?? null;
      const hidden = detail && ((detail.deviceId && allowed && !allowed.has(detail.deviceId)) || detail.rackHidden);
      return { ...hop, port: hidden ? null : detail, restricted: Boolean(hidden) };
    });
    return { complete: trace.complete, endPortId: trace.endPortId, hops };
  });
}
