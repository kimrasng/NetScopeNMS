import { and, eq, inArray, or, sql } from "drizzle-orm";
import { cables, devicePorts, type Database } from "@netpulse/shared";
import type { TraceCable, TracePort } from "./racks.js";

const MAX_ROUNDS = 64;

// Each port has at most one confirmed cable and one patch panel pair, so the
// reachable set from a start port is the path itself and stays small.
export async function loadTraceData(db: Database, startPortId: string): Promise<{ ports: TracePort[]; cables: TraceCable[] }> {
  const ports = new Map<string, TracePort>();
  const found = new Map<string, TraceCable>();
  let frontier = [startPortId];

  for (let round = 0; round < MAX_ROUNDS && frontier.length > 0; round += 1) {
    const rows = await db.select({ id: devicePorts.id, pairedPortId: devicePorts.pairedPortId }).from(devicePorts).where(inArray(devicePorts.id, frontier));
    const next = new Set<string>();
    for (const row of rows) {
      ports.set(row.id, row);
      if (row.pairedPortId && !ports.has(row.pairedPortId)) next.add(row.pairedPortId);
    }
    const touching = await db.select({ id: cables.id, portAId: cables.portAId, portBId: cables.portBId }).from(cables)
      .where(and(eq(cables.status, "confirmed"), or(inArray(cables.portAId, frontier), inArray(cables.portBId, frontier))));
    for (const cable of touching) {
      found.set(cable.id, cable);
      for (const id of [cable.portAId, cable.portBId]) if (!ports.has(id)) next.add(id);
    }
    frontier = [...next].filter(id => !ports.has(id));
  }
  return { ports: [...ports.values()], cables: [...found.values()] };
}

export interface TraceNode extends TracePort {
  deviceId: string | null;
  rackUnitId: string | null;
  name: string;
}

// Bulk variant: walks the confirmed paths of many start ports together, so the
// query count depends on the longest path rather than on the number of ports.
export async function loadTraceDataBulk(db: Pick<Database, "select">, startPortIds: string[]): Promise<{ ports: TraceNode[]; cables: TraceCable[] }> {
  const ports = new Map<string, TraceNode>();
  const found = new Map<string, TraceCable>();
  let frontier = [...new Set(startPortIds)];

  for (let round = 0; round < MAX_ROUNDS && frontier.length > 0; round += 1) {
    const frontierIds = sql`${sql.param(frontier)}::uuid[]`;
    const rows = await db.select({ id: devicePorts.id, pairedPortId: devicePorts.pairedPortId, deviceId: devicePorts.deviceId, rackUnitId: devicePorts.rackUnitId, name: devicePorts.name }).from(devicePorts).where(sql`${devicePorts.id} = any(${frontierIds})`);
    const next = new Set<string>();
    for (const row of rows) {
      ports.set(row.id, row);
      if (row.pairedPortId && !ports.has(row.pairedPortId)) next.add(row.pairedPortId);
    }
    const touching = await db.select({ id: cables.id, portAId: cables.portAId, portBId: cables.portBId }).from(cables)
      .where(and(eq(cables.status, "confirmed"), sql`(${cables.portAId} = any(${frontierIds}) or ${cables.portBId} = any(${frontierIds}))`));
    for (const cable of touching) {
      found.set(cable.id, cable);
      for (const id of [cable.portAId, cable.portBId]) if (!ports.has(id)) next.add(id);
    }
    frontier = [...next].filter(id => !ports.has(id));
  }
  return { ports: [...ports.values()], cables: [...found.values()] };
}
