import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { eq, and, inArray, isNotNull, sql } from "drizzle-orm";
import { topologyPositions, topologyEdges, devices, racks, rackUnits, devicePorts, cables } from "@netpulse/shared";
import { derivePhysicalLinks, filterLinksByScope } from "../services/physical-links.js";
import { authenticate, requireRole } from "../middleware/auth.js";
import { deviceScope, assertDeviceAccess, HttpError } from "../services/access.js";
import { emitDeviceEvent } from "../services/realtime.js";
const positionItemSchema = z.object({ deviceId: z.string().uuid(), x: z.number().finite(), y: z.number().finite() });
const edgeSchema = z.object({ sourceDeviceId: z.string().uuid(), targetDeviceId: z.string().uuid(), sourcePort: z.string().max(255).default("") }).refine(edge => edge.sourceDeviceId !== edge.targetDeviceId, "Select two different devices");
async function loadPhysicalLinks(app: FastifyInstance, request: FastifyRequest) {
  if (request.userDeviceIds && request.userDeviceIds.length === 0) return [];
  const confirmed = await app.db.select({ id: cables.id, portAId: cables.portAId, portBId: cables.portBId }).from(cables).where(eq(cables.status, "confirmed"));
  if (!confirmed.length) return [];
  const portIds = [...new Set(confirmed.flatMap(cable => [cable.portAId, cable.portBId]))];
  const ports = await app.db.select({ id: devicePorts.id, name: devicePorts.name, deviceId: devicePorts.deviceId, rackUnitId: devicePorts.rackUnitId, pairedPortId: devicePorts.pairedPortId }).from(devicePorts).where(sql`${devicePorts.id} = any(${sql.param(portIds)}::uuid[])`);
  const unitIds = [...new Set(ports.flatMap(port => port.rackUnitId ? [port.rackUnitId] : []))];
  const units = unitIds.length ? await app.db.select({ id: rackUnits.id, label: rackUnits.label }).from(rackUnits).where(inArray(rackUnits.id, unitIds)) : [];
  const panelLabels = new Map(units.map(unit => [unit.id, unit.label ?? "Patch panel"]));
  return filterLinksByScope(derivePhysicalLinks(ports, confirmed, panelLabels), request.userDeviceIds);
}
export async function topologyRoutes(app: FastifyInstance) {
  app.get("/graph", { preHandler: [authenticate] }, async request => {
    const { includePhysical } = request.query as { includePhysical?: string };
    const [nodes, edges, positions, placements, physicalLinks] = await Promise.all([
      app.db.select({ id: devices.id, name: devices.name, ip: devices.ip, status: devices.status, type: devices.type, groupId: devices.groupId, latitude: devices.latitude, longitude: devices.longitude, location: devices.location }).from(devices).where(deviceScope(request, devices.id)).orderBy(devices.name),
      app.db.select().from(topologyEdges).where(and(deviceScope(request, topologyEdges.sourceDeviceId), deviceScope(request, topologyEdges.targetDeviceId))),
      app.db.select().from(topologyPositions).where(and(eq(topologyPositions.userId, request.userId!), deviceScope(request, topologyPositions.deviceId))),
      app.db.select({ deviceId: rackUnits.deviceId, rackId: racks.id, rackName: racks.name, site: racks.site, room: racks.room, startUnit: rackUnits.startUnit, heightUnits: rackUnits.heightUnits, face: rackUnits.face })
        .from(rackUnits).innerJoin(racks, eq(racks.id, rackUnits.rackId))
        .where(and(isNotNull(rackUnits.deviceId), deviceScope(request, rackUnits.deviceId))),
      includePhysical === "false" ? [] : loadPhysicalLinks(app, request),
    ]);
    return { nodes, edges, positions, placements, physicalLinks };
  });
  app.get("/physical-links", { preHandler: [authenticate] }, async request => ({ data: await loadPhysicalLinks(app, request) }));
  app.get("/positions", { preHandler: [authenticate] }, async request => ({ data: await app.db.select().from(topologyPositions).where(and(eq(topologyPositions.userId, request.userId!), deviceScope(request, topologyPositions.deviceId))) }));
  app.put("/positions", { preHandler: [authenticate] }, async request => {
    const positions = z.array(positionItemSchema).min(1).max(5000).parse(request.body);
    const data = await app.db.transaction(async tx => {
      const saved = [];
      for (const position of positions) {
        const [row] = await tx.insert(topologyPositions).values({ userId: request.userId!, ...position }).onConflictDoUpdate({ target: [topologyPositions.userId, topologyPositions.deviceId], set: { x: position.x, y: position.y, updatedAt: new Date() } }).returning();
        saved.push(row);
      }
      return saved;
    });
    return { data };
  });
  app.post("/edges", { preHandler: [requireRole("super_admin", "admin", "operator")] }, async (request, reply) => {
    const body = edgeSchema.parse(request.body);
    await assertDeviceAccess(request, body.sourceDeviceId); await assertDeviceAccess(request, body.targetDeviceId);
    const [edge] = await app.db.insert(topologyEdges).values({ ...body, discoveryMethod: "manual" }).onConflictDoUpdate({ target: [topologyEdges.sourceDeviceId, topologyEdges.targetDeviceId, topologyEdges.sourcePort], set: { lastSeenAt: new Date() } }).returning();
    await emitDeviceEvent(app, "topology:updated", body.sourceDeviceId, { changed: true });
    return reply.code(201).send(edge);
  });
  app.delete("/edges/:id", { preHandler: [requireRole("super_admin", "admin", "operator")] }, async request => {
    const { id } = request.params as { id: string };
    const [edge] = await app.db.select().from(topologyEdges).where(and(eq(topologyEdges.id, id), deviceScope(request, topologyEdges.sourceDeviceId), deviceScope(request, topologyEdges.targetDeviceId)));
    if (!edge) throw new HttpError(404, "Connection not found");
    await app.db.delete(topologyEdges).where(eq(topologyEdges.id, id));
    await emitDeviceEvent(app, "topology:updated", edge.sourceDeviceId, { changed: true });
    return { ok: true };
  });
}
