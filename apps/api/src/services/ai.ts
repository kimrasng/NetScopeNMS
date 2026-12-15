import type { FastifyInstance, FastifyRequest } from "fastify";
import { and, eq, desc, sql } from "drizzle-orm";
import { aiProviders, incidents, incidentEvents, devices } from "@netpulse/shared";
import { AIEngine } from "@netpulse/ai-engine";
import { parse, astVisitor, toSql } from "pgsql-ast-parser";
import { deviceScope, HttpError, assertDeviceAccess } from "./access.js";
import { emitDeviceEvent } from "./realtime.js";
import { loadPhysicalContext } from "./physical-context.js";

export async function getDefaultEngine(app: FastifyInstance) {
  const providers = await app.db.select().from(aiProviders).where(eq(aiProviders.enabled, true));
  const provider = providers.find(p => p.isDefault) ?? providers[0];
  if (!provider) throw new HttpError(503, "No enabled AI provider configured");
  return new AIEngine({ type: provider.type, apiKey: provider.apiKey, model: provider.model ?? undefined, baseUrl: provider.baseUrl ?? undefined, enabled: true });
}

export const AI_DB_SCHEMA = [
  "Tables: devices(id,name,ip,type,status,location,tags), metrics(device_id,metric_name,value,timestamp), incidents(id,device_id,severity,status,title,started_at,resolved_at), interfaces(id,device_id,name,speed,status,in_bps,out_bps)",
  "racks(id,name,site,room,total_units,descending_units), rack_units(id,rack_id,device_id,kind,label,start_unit,height_units,face) -- device_id is NULL for passive units such as patch panels (kind 'patch_panel'); a device occupies start_unit..start_unit+height_units-1",
  "device_ports(id,device_id,rack_unit_id,interface_id,paired_port_id,name,label,port_type,side,speed_mbps) -- a port belongs to a device (device_id) or to a passive rack unit (rack_unit_id); patch panel ports are paired front/rear via paired_port_id",
  "cables(id,port_a_id,port_b_id,status,source,cable_type,length_meters,color,label_id) -- contains confirmed cables only (status is always 'confirmed'); a cable may end at a patch panel port rather than a device, so follow paired_port_id to reach the far device",
].join("\n");

const allowedTables = new Set(["devices", "metrics", "incidents", "interfaces", "racks", "rack_units", "device_ports", "cables"]);
const allowedFunctions = new Set(["count", "avg", "max", "min", "sum", "round", "coalesce", "nullif", "abs", "lower", "upper", "length", "date_trunc", "time_bucket", "now", "stddev", "stddev_pop", "regr_slope", "regr_intercept", "greatest", "least"]);
export function validateReadQuery(raw: string) {
  const statements = parse(raw);
  if (statements.length !== 1 || statements[0].type !== "select") throw new HttpError(400, "Only one SELECT query is supported");
  const visitor = astVisitor(map => ({
    tableRef: table => {
      if (table.schema || !allowedTables.has(table.name)) throw new HttpError(400, "Query contains an unsupported table");
    },
    call: call => {
      if (call.function.schema || !allowedFunctions.has(call.function.name.toLowerCase())) throw new HttpError(400, "Query contains an unsupported function");
      map.super().call(call);
    },
    selection: select => {
      if ("for" in select && select.for) throw new HttpError(400, "Locking queries are not supported");
      map.super().selection(select);
    },
  }));
  visitor.statement(statements[0]);
  const serialized = toSql.statement(statements[0]);
  if (/::\s*(?:reg\w+|["\w]+\s*\.)/i.test(serialized)) throw new HttpError(400, "Unsupported cast");
  return serialized;
}

export async function executeReadQuery(request: FastifyRequest, raw: string) {
  const validated = validateReadQuery(raw);
  // CTEs expose only public columns and scope every table before joins/aggregates.
  return request.server.db.transaction(async tx => {
    await tx.execute(sql`SET TRANSACTION READ ONLY`);
    await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
    return tx.execute(sql`
      WITH devices AS (
        SELECT id, name, ip, type, status, location, tags FROM public.devices WHERE ${deviceScope(request, devices.id)}
      ), metrics AS (
        SELECT device_id, metric_name, value, unit, timestamp FROM public.metrics WHERE device_id IN (SELECT id FROM devices)
      ), incidents AS (
        SELECT id, device_id, severity, status, title, started_at, resolved_at FROM public.incidents WHERE device_id IN (SELECT id FROM devices)
      ), interfaces AS (
        SELECT id, device_id, if_index, name, speed, status, in_bps, out_bps FROM public.interfaces WHERE device_id IN (SELECT id FROM devices)
      ), rack_units AS (
        SELECT id, rack_id, device_id, kind, label, start_unit, height_units, face FROM public.rack_units
        WHERE device_id IS NULL OR device_id IN (SELECT id FROM devices)
      ), racks AS (
        SELECT id, name, site, room, total_units, descending_units FROM public.racks
        WHERE ${request.userDeviceIds === null ? sql`true` : sql`id IN (SELECT rack_id FROM rack_units)`}
      ), device_ports AS (
        SELECT id, device_id, rack_unit_id, interface_id, paired_port_id, name, label, port_type, side, speed_mbps FROM public.device_ports
        WHERE device_id IN (SELECT id FROM devices) OR rack_unit_id IN (SELECT id FROM rack_units)
      ), cables AS (
        SELECT id, port_a_id, port_b_id, status, source, cable_type, length_meters, color, label_id FROM public.cables
        WHERE status = 'confirmed' AND port_a_id IN (SELECT id FROM device_ports) AND port_b_id IN (SELECT id FROM device_ports)
      ) SELECT * FROM (${sql.raw(validated)}) AS query_result LIMIT 1000
    `);
  });
}

export function matchDeviceNames(text: string, candidates: { id: string; name: string }[], max = 5) {
  const matched: string[] = [];
  const longestFirst = [...candidates].filter(device => device.name.length >= 2).sort((a, b) => b.name.length - a.name.length);
  for (const device of longestFirst) {
    const escaped = device.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(?<![\\w.-])${escaped}(?![\\w-])`, "i").test(text)) matched.push(device.id);
    if (matched.length >= max) break;
  }
  return matched;
}

export async function findMentionedDeviceIds(request: FastifyRequest, text: string, max = 5) {
  const candidates = await request.server.db.select({ id: devices.id, name: devices.name }).from(devices)
    .where(and(deviceScope(request, devices.id), sql`strpos(lower(${text}), lower(${devices.name})) > 0`)).limit(50);
  return matchDeviceNames(text, candidates, max);
}

export async function loadPhysicalContextSafe(request: FastifyRequest, deviceIds: string[]) {
  try {
    return await loadPhysicalContext(request.server.db, request, deviceIds);
  } catch (err) {
    request.log.warn(err, "Physical context unavailable for AI prompt");
    return "";
  }
}

export async function generateIncidentRca(request: FastifyRequest, id: string) {
  const app = request.server;
  const incident = await app.db.query.incidents.findFirst({ where: eq(incidents.id, id), with: { device: true } });
  if (!incident) throw new HttpError(404, "Incident not found");
  await assertDeviceAccess(request, incident.deviceId);
  const engine = await getDefaultEngine(app);
  const recent = await app.db.execute(sql`
    SELECT metric_name, AVG(value) AS avg_val, time_bucket('5 minutes', timestamp) AS bucket
    FROM metrics WHERE device_id = ${incident.deviceId} AND timestamp >= NOW() - INTERVAL '60 minutes'
    GROUP BY metric_name, bucket ORDER BY bucket DESC LIMIT 100
  `);
  const similar = await app.db.select().from(incidents).where(eq(incidents.deviceId, incident.deviceId)).orderBy(desc(incidents.startedAt)).limit(5);
  const physicalContext = await loadPhysicalContextSafe(request, [incident.deviceId]);
  const rca = await engine.generateRCA({
    incident: { title: incident.title, severity: incident.severity, metricName: incident.metricName ?? undefined, metricValue: incident.metricValue ?? undefined, startedAt: incident.startedAt.toISOString() },
    device: { name: incident.device.name, ip: incident.device.ip, type: incident.device.type, location: incident.device.location ?? undefined },
    recentMetrics: recent.map(r => ({ time: String(r.bucket), metricName: String(r.metric_name), value: Number(r.avg_val) })),
    similarIncidents: similar.map(i => ({ title: i.title, resolution: i.aiSummary ?? undefined })),
    physicalContext: physicalContext || undefined,
  });
  const [updated] = await app.db.update(incidents).set({ aiRca: JSON.stringify(rca), aiSummary: rca.summary, updatedAt: new Date() }).where(eq(incidents.id, id)).returning();
  await app.db.insert(incidentEvents).values({ incidentId: id, type: "ai_analysis", message: "AI root cause analysis generated", metadata: { rca }, createdBy: request.userId });
  await emitDeviceEvent(app, "incident:updated", incident.deviceId, updated);
  return { updated, rca };
}
