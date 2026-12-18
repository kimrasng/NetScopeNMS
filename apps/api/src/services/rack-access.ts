import type { FastifyRequest } from "fastify";
import { and, inArray, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { rackUnits, type Database } from "@netpulse/shared";
import { HttpError } from "./access.js";

// A restricted user sees a rack only when it holds at least one device they can access.
export function rackVisible(request: FastifyRequest, rackId: AnyColumn | SQL): SQL {
  const ids = request.userDeviceIds;
  if (ids === null) return sql`true`;
  if (!ids?.length) return sql`false`;
  return sql`exists (select 1 from rack_units ru_scope where ru_scope.rack_id = ${rackId} and ${inArray(sql`ru_scope.device_id`, ids)})`;
}

export async function visibleRackIds(db: Database, request: FastifyRequest, rackIds: string[]): Promise<Set<string>> {
  const unique = [...new Set(rackIds)];
  const ids = request.userDeviceIds;
  if (ids === null) return new Set(unique);
  if (unique.length === 0 || !ids?.length) return new Set();
  const rows = await db.selectDistinct({ rackId: rackUnits.rackId }).from(rackUnits)
    .where(and(inArray(rackUnits.rackId, unique), inArray(rackUnits.deviceId, ids)));
  return new Set(rows.map(row => row.rackId));
}

export async function assertRackVisible(request: FastifyRequest, rackId: string) {
  const visible = await visibleRackIds(request.server.db, request, [rackId]);
  if (!visible.has(rackId)) throw new HttpError(404, "Rack not found");
}

// Counts only devices the user can access; occupied U stays physical because it reveals no identity.
export function visibleDeviceCount(request: FastifyRequest, rackId: AnyColumn | SQL): SQL<number> {
  const ids = request.userDeviceIds;
  if (ids === null) return sql<number>`(select count(*) from rack_units ru where ru.rack_id = ${rackId} and ru.device_id is not null)`;
  if (!ids?.length) return sql<number>`0`;
  return sql<number>`(select count(*) from rack_units ru where ru.rack_id = ${rackId} and ${inArray(sql`ru.device_id`, ids)})`;
}
