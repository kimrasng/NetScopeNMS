import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { racks, rackUnits, devices, devicePorts } from "@netpulse/shared";
import { authenticate, requireRole } from "../middleware/auth.js";
import { assertDeviceAccess, HttpError } from "../services/access.js";
import { bodySchema } from "../services/contracts.js";
import { DUPLICATE_RACK_MESSAGE, findUnitConflict, fitsInRack, occupiedMessage, generatePatchPanelPorts, isUniqueViolation, RACK_NAME_UNIQUE_CONSTRAINT, type RackFace, type RackSlot } from "../services/racks.js";
import { assertRackVisible, rackVisible, visibleDeviceCount } from "../services/rack-access.js";
import { logAudit } from "./audit-logs.js";

const optionalText = z.string().max(255).nullable().optional().transform(value => {
  if (value === undefined) return undefined;
  return value?.trim() || null;
});
export const rackSchema = z.object({
  name: z.string().trim().min(1).max(255),
  site: optionalText,
  room: optionalText,
  totalUnits: z.number().int().min(1).max(100).default(42),
  descendingUnits: z.boolean().default(false),
  notes: z.string().max(2000).nullable().optional(),
});
const unitKindSchema = z.enum(["device", "patch_panel", "pdu", "blank", "other", "reserved"]);
const faceSchema = z.enum(["front", "rear", "both"]);
const slotSchema = z.enum(["full", "left", "right"]);
export const unitSchema = z.object({
  kind: unitKindSchema.default("device"),
  deviceId: z.string().uuid().nullable().optional(),
  label: z.string().max(255).nullable().optional(),
  startUnit: z.number().int().min(1),
  heightUnits: z.number().int().min(1).max(100).default(1),
  face: faceSchema.default("front"),
  slot: slotSchema.default("full"),
  notes: z.string().max(2000).nullable().optional(),
}).superRefine((unit, ctx) => {
  if (unit.kind === "device" && !unit.deviceId) ctx.addIssue({ code: "custom", path: ["deviceId"], message: "deviceId is required for device units" });
  if (unit.kind !== "device" && unit.deviceId) ctx.addIssue({ code: "custom", path: ["deviceId"], message: "deviceId is only allowed for device units" });
  if (unit.kind !== "device" && !unit.label) ctx.addIssue({ code: "custom", path: ["label"], message: "label is required for non-device units" });
});
const unitUpdateSchema = z.object({
  label: z.string().max(255).nullable().optional(),
  startUnit: z.number().int().min(1).optional(),
  heightUnits: z.number().int().min(1).max(100).optional(),
  face: faceSchema.optional(),
  slot: slotSchema.optional(),
  notes: z.string().max(2000).nullable().optional(),
});
export { unitUpdateSchema };
const duplicateSchema = z.object({ name: z.string().trim().min(1).max(255) });
const panelPortsSchema = z.object({ count: z.number().int().min(1).max(96), portType: z.string().min(1).max(30).default("rj45") });

type Tx = Parameters<Parameters<FastifyInstance["db"]["transaction"]>[0]>[0];

function requireFullScope(request: FastifyRequest) {
  if (request.userScope !== "all") throw new HttpError(403, "Full scope required");
}

function rethrowDuplicateRack(error: unknown): never {
  if (isUniqueViolation(error, RACK_NAME_UNIQUE_CONSTRAINT)) throw new HttpError(409, DUPLICATE_RACK_MESSAGE);
  throw error;
}

async function lockRack(tx: Tx, rackId: string) {
  const [rack] = await tx.select().from(racks).where(eq(racks.id, rackId)).for("update");
  if (!rack) throw new HttpError(404, "Rack not found");
  return rack;
}

async function assertPlacement(tx: Tx, rack: typeof racks.$inferSelect, span: { id?: string; startUnit: number; heightUnits: number; face: RackFace; slot?: RackSlot }) {
  if (!fitsInRack(span, rack.totalUnits)) throw new HttpError(400, `Placement exceeds the rack height of ${rack.totalUnits}U`);
  const existing = await tx.select({ id: rackUnits.id, startUnit: rackUnits.startUnit, heightUnits: rackUnits.heightUnits, face: rackUnits.face, slot: rackUnits.slot, label: rackUnits.label }).from(rackUnits).where(eq(rackUnits.rackId, rack.id));
  const conflict = findUnitConflict(existing.map(unit => ({ ...unit, face: unit.face as RackFace, slot: unit.slot as RackSlot })), span);
  if (conflict) throw new HttpError(409, occupiedMessage(conflict));
}

export async function rackRoutes(app: FastifyInstance) {
  app.get("/", { preHandler: [authenticate] }, async request => {
    const deviceCount = visibleDeviceCount(request, sql`racks.id`);
    const data = await app.db.select({
      id: racks.id, name: racks.name, site: racks.site, room: racks.room, totalUnits: racks.totalUnits,
      descendingUnits: racks.descendingUnits, notes: racks.notes, createdAt: racks.createdAt, updatedAt: racks.updatedAt,
      usedUnits: sql<number>`(select count(distinct occupied.u) from rack_units ru cross join lateral generate_series(ru.start_unit, ru.start_unit + ru.height_units - 1) as occupied(u) where ru.rack_id = racks.id)`.mapWith(Number),
      deviceCount: deviceCount.mapWith(Number),
    }).from(racks).where(rackVisible(request, racks.id)).orderBy(racks.site, racks.room, racks.name);
    return { data };
  });

  app.get("/panels", { preHandler: [authenticate] }, async request => {
    const data = await app.db.select({ id: rackUnits.id, label: rackUnits.label, rackId: racks.id, rackName: racks.name, startUnit: rackUnits.startUnit, heightUnits: rackUnits.heightUnits })
      .from(rackUnits).innerJoin(racks, eq(racks.id, rackUnits.rackId)).where(and(eq(rackUnits.kind, "patch_panel"), rackVisible(request, racks.id))).orderBy(racks.name, rackUnits.startUnit);
    return { data };
  });

  app.get("/by-device/:deviceId", { preHandler: [authenticate] }, async request => {
    const { deviceId } = request.params as { deviceId: string };
    await assertDeviceAccess(request, deviceId);
    const [placement] = await app.db.select({
      unitId: rackUnits.id, rackId: racks.id, rackName: racks.name, site: racks.site, room: racks.room,
      startUnit: rackUnits.startUnit, heightUnits: rackUnits.heightUnits, face: rackUnits.face, slot: rackUnits.slot, totalUnits: racks.totalUnits,
    }).from(rackUnits).innerJoin(racks, eq(racks.id, rackUnits.rackId)).where(eq(rackUnits.deviceId, deviceId));
    return { data: placement ?? null };
  });

  app.get("/:id", { preHandler: [authenticate] }, async request => {
    const { id } = request.params as { id: string };
    const [rack] = await app.db.select().from(racks).where(and(eq(racks.id, id), rackVisible(request, racks.id)));
    if (!rack) throw new HttpError(404, "Rack not found");
    const rows = await app.db.select({
      id: rackUnits.id, rackId: rackUnits.rackId, deviceId: rackUnits.deviceId, kind: rackUnits.kind, label: rackUnits.label,
      startUnit: rackUnits.startUnit, heightUnits: rackUnits.heightUnits, face: rackUnits.face, slot: rackUnits.slot, notes: rackUnits.notes,
      deviceName: devices.name, deviceIp: devices.ip, deviceType: devices.type, deviceStatus: devices.status,
      portCount: sql<number>`(select count(*) from ${devicePorts} where ${devicePorts.rackUnitId} = ${rackUnits.id} or (${rackUnits.deviceId} is not null and ${devicePorts.deviceId} = ${rackUnits.deviceId}))`.mapWith(Number),
    }).from(rackUnits).leftJoin(devices, eq(devices.id, rackUnits.deviceId)).where(eq(rackUnits.rackId, id)).orderBy(rackUnits.startUnit);
    const allowed = request.userDeviceIds === null ? null : new Set(request.userDeviceIds);
    const units = rows.map(unit => unit.deviceId && allowed && !allowed.has(unit.deviceId)
      ? { ...unit, deviceId: null, label: "Restricted", deviceName: null, deviceIp: null, deviceType: null, deviceStatus: null, notes: null, restricted: true }
      : { ...unit, restricted: false });
    return { ...rack, units };
  });

  app.post("/", { schema: bodySchema(rackSchema), preHandler: [requireRole("super_admin", "admin", "operator")] }, async (request, reply) => {
    requireFullScope(request);
    const body = rackSchema.parse(request.body);
    const [rack] = await app.db.insert(racks).values(body).returning().catch(rethrowDuplicateRack);
    await logAudit(app.db, { userId: request.userId, action: "rack.create", resource: "rack", resourceId: rack.id, details: body, ipAddress: request.ip }, request);
    return reply.code(201).send(rack);
  });

  // Duplicates a rack inside one transaction: passives and reservations keep their label and notes,
  // managed placements become anonymous reservations, patch panel ports keep their front/rear pairs,
  // and no cable record is ever copied.
  app.post("/:id/duplicate", { preHandler: [requireRole("super_admin", "admin", "operator")] }, async (request, reply) => {
    requireFullScope(request);
    const { id } = request.params as { id: string };
    const body = duplicateSchema.parse(request.body);
    await assertRackVisible(request, id);
    const result = await app.db.transaction(async tx => {
      const source = await lockRack(tx, id);
      const sourceUnits = await tx.select().from(rackUnits).where(eq(rackUnits.rackId, source.id)).orderBy(rackUnits.startUnit);
      const [created] = await tx.insert(racks).values({
        name: body.name, site: source.site, room: source.room, totalUnits: source.totalUnits,
        descendingUnits: source.descendingUnits, notes: source.notes,
      }).returning().catch(rethrowDuplicateRack);
      const unitIdBy = new Map<string, string>();
      const unitValues: (typeof rackUnits.$inferInsert)[] = [];
      for (const unit of sourceUnits) {
        const newId = randomUUID();
        unitIdBy.set(unit.id, newId);
        const managed = unit.deviceId !== null || unit.kind === "device";
        unitValues.push({
          id: newId, rackId: created.id, deviceId: null,
          kind: managed ? "reserved" : unit.kind,
          label: managed ? null : unit.label,
          startUnit: unit.startUnit, heightUnits: unit.heightUnits, face: unit.face, slot: unit.slot,
          notes: managed ? null : unit.notes,
        });
      }
      const portValues: (typeof devicePorts.$inferInsert)[] = [];
      for (const unit of sourceUnits.filter(candidate => candidate.kind === "patch_panel")) {
        const ports = await tx.select().from(devicePorts).where(eq(devicePorts.rackUnitId, unit.id));
        if (ports.length === 0) continue;
        const portIdBy = new Map(ports.map(port => [port.id, randomUUID()]));
        for (const port of ports) {
          portValues.push({
            id: portIdBy.get(port.id)!,
            rackUnitId: unitIdBy.get(unit.id)!,
            name: port.name, label: port.label, portType: port.portType, side: port.side, speedMbps: port.speedMbps,
            pairedPortId: port.pairedPortId ? portIdBy.get(port.pairedPortId) ?? null : null,
          });
        }
      }
      if (unitValues.length > 0) await tx.insert(rackUnits).values(unitValues);
      if (portValues.length > 0) await tx.insert(devicePorts).values(portValues);
      return { rack: created, units: unitValues.length, ports: portValues.length };
    });
    await logAudit(app.db, { userId: request.userId, action: "rack.duplicate", resource: "rack", resourceId: result.rack.id, details: { sourceRackId: id, name: result.rack.name, units: result.units, ports: result.ports, cables: 0 }, ipAddress: request.ip }, request);
    return reply.code(201).send({ ...result, cables: 0 });
  });

  app.put("/:id", { schema: bodySchema(rackSchema.partial()), preHandler: [requireRole("super_admin", "admin", "operator")] }, async request => {
    requireFullScope(request);
    const { id } = request.params as { id: string };
    const body = rackSchema.partial().parse(request.body);
    const rack = await app.db.transaction(async tx => {
      const current = await lockRack(tx, id);
      if (body.totalUnits !== undefined && body.totalUnits < current.totalUnits) {
        const [top] = await tx.select({ top: sql<number>`coalesce(max(${rackUnits.startUnit} + ${rackUnits.heightUnits} - 1), 0)`.mapWith(Number) }).from(rackUnits).where(eq(rackUnits.rackId, id));
        if (top.top > body.totalUnits) throw new HttpError(409, `Cannot shrink below ${top.top}U while units are placed there`);
      }
      const [updated] = await tx.update(racks).set({ ...body, updatedAt: new Date() }).where(eq(racks.id, id)).returning().catch(rethrowDuplicateRack);
      return updated;
    });
    await logAudit(app.db, { userId: request.userId, action: "rack.update", resource: "rack", resourceId: id, details: body, ipAddress: request.ip }, request);
    return rack;
  });

  app.delete("/:id", { preHandler: [requireRole("super_admin", "admin")] }, async request => {
    requireFullScope(request);
    const { id } = request.params as { id: string };
    const [rack] = await app.db.delete(racks).where(eq(racks.id, id)).returning();
    if (!rack) throw new HttpError(404, "Rack not found");
    await logAudit(app.db, { userId: request.userId, action: "rack.delete", resource: "rack", resourceId: id, ipAddress: request.ip }, request);
    return { ok: true };
  });

  app.post("/:id/units", { schema: bodySchema(unitSchema), preHandler: [requireRole("super_admin", "admin", "operator")] }, async (request, reply) => {
    requireFullScope(request);
    const { id } = request.params as { id: string };
    const body = unitSchema.parse(request.body);
    if (body.deviceId) await assertDeviceAccess(request, body.deviceId);
    const unit = await app.db.transaction(async tx => {
      const rack = await lockRack(tx, id);
      if (body.deviceId) {
        const [placed] = await tx.select({ id: rackUnits.id }).from(rackUnits).where(eq(rackUnits.deviceId, body.deviceId));
        if (placed) throw new HttpError(409, "Device is already placed in a rack");
      }
      await assertPlacement(tx, rack, body);
      const [created] = await tx.insert(rackUnits).values({ ...body, rackId: id, deviceId: body.deviceId ?? null }).returning();
      return created;
    });
    await logAudit(app.db, { userId: request.userId, action: "rack.unit.create", resource: "rack_unit", resourceId: unit.id, details: { rackId: id, ...body }, ipAddress: request.ip }, request);
    return reply.code(201).send(unit);
  });

  app.put("/units/:unitId", { schema: bodySchema(unitUpdateSchema), preHandler: [requireRole("super_admin", "admin", "operator")] }, async request => {
    requireFullScope(request);
    const { unitId } = request.params as { unitId: string };
    const body = unitUpdateSchema.parse(request.body);
    const unit = await app.db.transaction(async tx => {
      const [current] = await tx.select().from(rackUnits).where(eq(rackUnits.id, unitId));
      if (!current) throw new HttpError(404, "Rack unit not found");
      const rack = await lockRack(tx, current.rackId);
      const next = {
        id: unitId,
        startUnit: body.startUnit ?? current.startUnit,
        heightUnits: body.heightUnits ?? current.heightUnits,
        face: (body.face ?? current.face) as RackFace,
        slot: (body.slot ?? current.slot) as RackSlot,
      };
      await assertPlacement(tx, rack, next);
      const [updated] = await tx.update(rackUnits).set({ ...body, updatedAt: new Date() }).where(eq(rackUnits.id, unitId)).returning();
      return updated;
    });
    await logAudit(app.db, { userId: request.userId, action: "rack.unit.update", resource: "rack_unit", resourceId: unitId, details: body, ipAddress: request.ip }, request);
    return unit;
  });

  app.delete("/units/:unitId", { preHandler: [requireRole("super_admin", "admin", "operator")] }, async request => {
    requireFullScope(request);
    const { unitId } = request.params as { unitId: string };
    const [unit] = await app.db.delete(rackUnits).where(eq(rackUnits.id, unitId)).returning();
    if (!unit) throw new HttpError(404, "Rack unit not found");
    await logAudit(app.db, { userId: request.userId, action: "rack.unit.delete", resource: "rack_unit", resourceId: unitId, ipAddress: request.ip }, request);
    return { ok: true };
  });

  app.post("/units/:unitId/patch-panel-ports", { schema: bodySchema(panelPortsSchema), preHandler: [requireRole("super_admin", "admin", "operator")] }, async (request, reply) => {
    requireFullScope(request);
    const { unitId } = request.params as { unitId: string };
    const body = panelPortsSchema.parse(request.body);
    const created = await app.db.transaction(async tx => {
      const [unit] = await tx.select().from(rackUnits).where(and(eq(rackUnits.id, unitId)));
      if (!unit) throw new HttpError(404, "Rack unit not found");
      if (unit.kind !== "patch_panel") throw new HttpError(400, "Ports can only be generated for patch panel units");
      const [existing] = await tx.select({ total: sql<number>`count(*)`.mapWith(Number) }).from(devicePorts).where(eq(devicePorts.rackUnitId, unitId));
      if (existing.total > 0) throw new HttpError(409, "Patch panel already has ports");
      const generated = generatePatchPanelPorts(body.count);
      const rows = await tx.insert(devicePorts).values(generated.map(port => ({ rackUnitId: unitId, name: port.name, side: port.side, portType: body.portType }))).returning();
      const idByName = new Map(rows.map(row => [row.name, row.id]));
      for (const port of generated) {
        const pairName = generated.find(candidate => candidate.key === port.pairKey)!.name;
        await tx.update(devicePorts).set({ pairedPortId: idByName.get(pairName)! }).where(eq(devicePorts.id, idByName.get(port.name)!));
      }
      return rows.length;
    });
    await logAudit(app.db, { userId: request.userId, action: "rack.patch_panel.ports", resource: "rack_unit", resourceId: unitId, details: body, ipAddress: request.ip }, request);
    return reply.code(201).send({ created });
  });
}
