import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { and, eq, inArray, notInArray, or } from "drizzle-orm";
import { cables, devicePorts, devices, racks, rackUnits } from "@netpulse/shared";
import { requireRole } from "../middleware/auth.js";
import { deviceScope, HttpError } from "../services/access.js";
import { bodySchema } from "../services/contracts.js";
import {
  buildPreview, MAX_CSV_LENGTH, parseImportCsv, planCables, planPlacements,
  type CablePlan, type CsvRow, type ImportKind, type PlacementPlan, type PreviewResponse,
} from "../services/rack-import.js";
import { DUPLICATE_RACK_MESSAGE, generatePatchPanelPorts, isUniqueViolation, RACK_NAME_UNIQUE_CONSTRAINT, type RackFace, type RackSlot } from "../services/racks.js";
import { logAudit } from "./audit-logs.js";

const importSchema = z.object({ kind: z.enum(["placements", "cables"]), csv: z.string().min(1).max(MAX_CSV_LENGTH) });
const CHUNK = 1000;

type Tx = Parameters<Parameters<FastifyInstance["db"]["transaction"]>[0]>[0];
type Db = FastifyInstance["db"];

class ImportRejected extends Error {
  constructor(public preview: PreviewResponse) { super("Import rejected"); }
}

function requireFullScope(request: FastifyRequest) {
  if (request.userScope !== "all") throw new HttpError(403, "Full scope required");
}

function chunked<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += CHUNK) out.push(items.slice(index, index + CHUNK));
  return out;
}

function parseRows(kind: ImportKind, csv: string): CsvRow[] {
  const parsed = parseImportCsv(kind, csv);
  if (parsed.error !== undefined) throw new HttpError(400, parsed.error);
  return parsed.rows;
}

function loadDevices(db: Db | Tx, request: FastifyRequest) {
  return db.select({ id: devices.id, name: devices.name, ip: devices.ip }).from(devices).where(deviceScope(request, devices.id));
}

// ─── Planning (read-only) ────────────────────────────

async function planPlacementImport(db: Db | Tx, request: FastifyRequest, rows: CsvRow[], lock: boolean): Promise<PlacementPlan> {
  if (lock) {
    const names = [...new Set(rows.map(row => row.values.rack).filter(Boolean))];
    if (names.length > 0) await db.select({ id: racks.id }).from(racks).where(inArray(racks.name, names)).for("update");
  }
  const [rackRows, unitRows, deviceRows] = await Promise.all([
    db.select({ id: racks.id, name: racks.name, site: racks.site, room: racks.room, totalUnits: racks.totalUnits }).from(racks),
    db.select({ id: rackUnits.id, rackId: rackUnits.rackId, deviceId: rackUnits.deviceId, startUnit: rackUnits.startUnit, heightUnits: rackUnits.heightUnits, face: rackUnits.face, slot: rackUnits.slot }).from(rackUnits),
    loadDevices(db, request),
  ]);
  return planPlacements(rows, { racks: rackRows, units: unitRows.map(unit => ({ ...unit, face: unit.face as RackFace, slot: unit.slot as RackSlot })), devices: deviceRows });
}

async function planCableImport(db: Db | Tx, request: FastifyRequest, rows: CsvRow[]): Promise<CablePlan> {
  const [deviceRows, panels, ports, cableRows] = await Promise.all([
    loadDevices(db, request),
    db.select({ id: rackUnits.id, label: rackUnits.label }).from(rackUnits).where(eq(rackUnits.kind, "patch_panel")),
    db.select({ id: devicePorts.id, deviceId: devicePorts.deviceId, rackUnitId: devicePorts.rackUnitId, name: devicePorts.name }).from(devicePorts),
    db.select({ id: cables.id, portAId: cables.portAId, portBId: cables.portBId, status: cables.status }).from(cables).where(inArray(cables.status, ["confirmed", "suggested"])),
  ]);
  const accessible = new Set(deviceRows.map(device => device.id));
  const visiblePorts = ports.filter(port => port.deviceId === null || accessible.has(port.deviceId));
  return planCables(rows, { devices: deviceRows, panels, ports: visiblePorts, cables: cableRows });
}

// ─── Applying ────────────────────────────────────────

async function applyPlacements(tx: Tx, plan: PlacementPlan) {
  const rackIds = new Map<string, string>();
  for (const spec of plan.racksToCreate) {
    const [created] = await tx.insert(racks).values({ name: spec.name, site: spec.site, room: spec.room, totalUnits: spec.totalUnits }).returning({ id: racks.id });
    rackIds.set(spec.key, created.id);
  }
  const unitValues: (typeof rackUnits.$inferInsert)[] = [];
  const portValues: (typeof devicePorts.$inferInsert)[] = [];
  for (const row of plan.rows) {
    const action = row.action;
    if (row.status !== "create" || !action) continue;
    const rackId = action.rackId ?? rackIds.get(action.rackKey);
    if (!rackId) throw new HttpError(500, "Rack could not be resolved");
    const id = randomUUID();
    unitValues.push({ id, rackId, deviceId: action.deviceId, kind: action.kind, label: action.label, startUnit: action.startUnit, heightUnits: action.heightUnits, face: action.face, slot: action.slot });
    if (action.ports) {
      const generated = generatePatchPanelPorts(action.ports);
      const idByKey = new Map(generated.map(port => [port.key, randomUUID()]));
      for (const port of generated) {
        portValues.push({ id: idByKey.get(port.key), rackUnitId: id, name: port.name, side: port.side, portType: "rj45", pairedPortId: idByKey.get(port.pairKey) });
      }
    }
  }
  for (const batch of chunked(unitValues)) await tx.insert(rackUnits).values(batch);
  for (const batch of chunked(portValues)) await tx.insert(devicePorts).values(batch);
  return unitValues.length;
}

async function applyCables(tx: Tx, plan: CablePlan) {
  const creates = plan.rows.flatMap(row => (row.status === "create" && row.action ? [row.action] : []));
  const newPorts = new Map<string, { id: string; deviceId: string; name: string }>();
  for (const action of creates) {
    for (const endpoint of [action.a, action.b]) {
      if (endpoint.newPort && !newPorts.has(endpoint.key)) newPorts.set(endpoint.key, { id: randomUUID(), ...endpoint.newPort });
    }
  }
  for (const batch of chunked([...newPorts.values()])) await tx.insert(devicePorts).values(batch);

  const portId = (endpoint: { key: string; portId: string | null }) => endpoint.portId ?? newPorts.get(endpoint.key)?.id ?? "";
  const touched = creates.flatMap(action => [portId(action.a), portId(action.b)]);
  const promoted = creates.flatMap(action => (action.promoteCableId ? [action.promoteCableId] : []));
  for (const batch of chunked(touched)) {
    await tx.delete(cables).where(and(
      eq(cables.status, "suggested"),
      or(inArray(cables.portAId, batch), inArray(cables.portBId, batch)),
      promoted.length > 0 ? notInArray(cables.id, promoted) : undefined,
    ));
  }

  const inserts: (typeof cables.$inferInsert)[] = [];
  for (const action of creates) {
    const fields = { cableType: action.cableType, color: action.color, labelId: action.labelId, lengthMeters: action.lengthMeters };
    const base = { portAId: portId(action.a), portBId: portId(action.b) };
    if (action.promoteCableId) {
      const defined = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null));
      await tx.update(cables).set({ ...base, ...defined, status: "confirmed", updatedAt: new Date() }).where(eq(cables.id, action.promoteCableId));
    } else inserts.push({ ...base, ...fields, status: "confirmed", source: "manual" });
  }
  for (const batch of chunked(inserts)) await tx.insert(cables).values(batch);
  return { created: creates.length, portsCreated: newPorts.size };
}

export async function rackImportRoutes(app: FastifyInstance) {
  const options = { schema: bodySchema(importSchema), bodyLimit: 4 * 1024 * 1024, preHandler: [requireRole("super_admin", "admin", "operator")] };

  app.post("/preview", options, async request => {
    requireFullScope(request);
    const body = importSchema.parse(request.body);
    const rows = parseRows(body.kind, body.csv);
    if (body.kind === "placements") {
      const plan = await planPlacementImport(app.db, request, rows, false);
      return buildPreview(body.kind, plan.rows, plan.newRacks);
    }
    const plan = await planCableImport(app.db, request, rows);
    return buildPreview(body.kind, plan.rows);
  });

  app.post("/commit", options, async (request, reply) => {
    requireFullScope(request);
    const body = importSchema.parse(request.body);
    const rows = parseRows(body.kind, body.csv);
    try {
      const result = await app.db.transaction(async tx => {
        const plan = body.kind === "placements" ? await planPlacementImport(tx, request, rows, true) : await planCableImport(tx, request, rows);
        const newRacks = "newRacks" in plan ? plan.newRacks : [];
        const preview = buildPreview(body.kind, plan.rows, newRacks);
        if (preview.summary.error > 0) throw new ImportRejected(preview);
        const extra = "racksToCreate" in plan
          ? { created: await applyPlacements(tx, plan), racksCreated: plan.racksToCreate.length }
          : await applyCables(tx, plan);
        return { ...extra, skipped: preview.summary.skip };
      });
      await logAudit(app.db, { userId: request.userId, action: "rack.import", resource: "rack_import", details: { kind: body.kind, ...result }, ipAddress: request.ip }, request);
      return { created: result.created, skipped: result.skipped };
    } catch (error) {
      if (error instanceof ImportRejected) return reply.code(409).send({ ...error.preview, error: "The import contains errors. Run Preview again to review them." });
      if (isUniqueViolation(error, RACK_NAME_UNIQUE_CONSTRAINT)) throw new HttpError(409, DUPLICATE_RACK_MESSAGE);
      throw error;
    }
  });
}
