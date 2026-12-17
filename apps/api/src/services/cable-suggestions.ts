import { and, eq, inArray, isNotNull, ne, or } from "drizzle-orm";
import { cables, cableSuggestionRuns, devicePorts, devices, rackUnits, topologyEdges, type Database, type SuggestionRunIssue } from "@netpulse/shared";
import { selectRunsToPrune } from "./cable-suggestion-runs.js";

const PORT_PREFIXES: Array<[RegExp, string]> = [
  [/^hundredgige?/, "hu"],
  [/^fortygige?/, "fo"],
  [/^twentyfivegige?/, "twe"],
  [/^tengigabitethernet/, "te"],
  [/^tengige?/, "te"],
  [/^gigabitethernet/, "gi"],
  [/^fastethernet/, "fa"],
  [/^ethernet/, "eth"],
];

export function normalizePortName(name: string) {
  const compact = name.trim().toLowerCase().replace(/\s+/g, "");
  for (const [pattern, short] of PORT_PREFIXES) {
    if (pattern.test(compact)) return compact.replace(pattern, short);
  }
  return compact;
}

export const SUGGESTION_EDGE_MAX_AGE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface SuggestionEdge {
  id: string;
  sourceDeviceId: string;
  targetDeviceId: string;
  localPort: string;
  remotePort: string;
  lastSeenAt: Date;
  localPortInferred?: boolean;
}

export interface SuggestionPort {
  id: string;
  deviceId: string;
  name: string;
  label: string | null;
}

export interface SuggestionCable {
  id: string;
  portAId: string;
  portBId: string;
  status: string;
}

export type SuggestionSource = "lldp" | "lldp_inferred";

export interface SuggestionPlan {
  suggestions: Array<{ portAId: string; portBId: string; edgeId: string; source: SuggestionSource }>;
  conflicts: Array<{ edgeId: string; portAId: string; portBId: string; reason: "port_in_use"; conflictingCableId: string }>;
  unmatched: Array<{ edgeId: string; reason: "port_not_found" | "inferred_port_unresolved" | "same_port"; inferred: boolean }>;
  supportedPairs: Set<string>;
  checkedEdges: number;
}

export interface PlanOptions {
  now?: Date;
  maxAgeDays?: number;
}

export function pairKey(a: string, b: string) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function findPort(ports: SuggestionPort[], deviceId: string, name: string) {
  const wanted = normalizePortName(name);
  const candidates = ports.filter(port => port.deviceId === deviceId);
  return candidates.find(port => normalizePortName(port.name) === wanted)
    ?? candidates.find(port => port.label && normalizePortName(port.label) === wanted);
}

export function planCableSuggestions(edges: SuggestionEdge[], ports: SuggestionPort[], cables: SuggestionCable[], options: PlanOptions = {}): SuggestionPlan {
  const now = (options.now ?? new Date()).getTime();
  const maxAgeMs = (options.maxAgeDays ?? SUGGESTION_EDGE_MAX_AGE_DAYS) * DAY_MS;
  const fresh = edges.filter(edge => now - edge.lastSeenAt.getTime() <= maxAgeMs)
    .sort((a, b) => Number(Boolean(a.localPortInferred)) - Number(Boolean(b.localPortInferred)));
  const plan: SuggestionPlan = { suggestions: [], conflicts: [], unmatched: [], supportedPairs: new Set(), checkedEdges: fresh.length };
  const knownPairs = new Set(cables.map(cable => pairKey(cable.portAId, cable.portBId)));
  const confirmedByPort = new Map<string, string>();
  for (const cable of cables) {
    if (cable.status === "confirmed") { confirmedByPort.set(cable.portAId, cable.id); confirmedByPort.set(cable.portBId, cable.id); }
  }

  for (const edge of fresh) {
    const inferred = Boolean(edge.localPortInferred);
    const local = findPort(ports, edge.sourceDeviceId, edge.localPort);
    const remote = findPort(ports, edge.targetDeviceId, edge.remotePort);
    if (!local || !remote) {
      plan.unmatched.push({ edgeId: edge.id, reason: !local && inferred ? "inferred_port_unresolved" : "port_not_found", inferred });
      continue;
    }
    if (local.id === remote.id) { plan.unmatched.push({ edgeId: edge.id, reason: "same_port", inferred }); continue; }

    const key = pairKey(local.id, remote.id);
    plan.supportedPairs.add(key);
    if (knownPairs.has(key)) continue;
    const conflictingCableId = confirmedByPort.get(local.id) ?? confirmedByPort.get(remote.id);
    if (conflictingCableId) {
      plan.conflicts.push({ edgeId: edge.id, portAId: local.id, portBId: remote.id, reason: "port_in_use", conflictingCableId });
      continue;
    }
    knownPairs.add(key);
    plan.suggestions.push({ portAId: local.id, portBId: remote.id, edgeId: edge.id, source: inferred ? "lldp_inferred" : "lldp" });
  }
  return plan;
}

export function selectStaleSuggestions(cables: Array<{ id: string; portAId: string; portBId: string }>, supportedPairs: Set<string>) {
  return cables.filter(cable => !supportedPairs.has(pairKey(cable.portAId, cable.portBId))).map(cable => cable.id);
}

// ─── Persistence ─────────────────────────────────────

export interface SuggestionRunOptions {
  trigger: "manual" | "auto";
  userId?: string | null;
  maxAgeDays?: number;
}

export interface SuggestionRunResult {
  runId: string;
  edges: number;
  created: number;
  removed: number;
  conflicts: SuggestionRunIssue[];
  unmatched: SuggestionRunIssue[];
}

export async function generateCableSuggestions(db: Database, options: SuggestionRunOptions): Promise<SuggestionRunResult> {
  const maxAgeDays = options.maxAgeDays ?? SUGGESTION_EDGE_MAX_AGE_DAYS;
  return db.transaction(async tx => {
    const now = new Date();
    const rawEdges = await tx.select({ id: topologyEdges.id, sourceDeviceId: topologyEdges.sourceDeviceId, targetDeviceId: topologyEdges.targetDeviceId, localPort: topologyEdges.localPort, remotePort: topologyEdges.remotePort, lastSeenAt: topologyEdges.lastSeenAt, localPortInferred: topologyEdges.localPortInferred })
      .from(topologyEdges).where(and(eq(topologyEdges.discoveryMethod, "lldp"), isNotNull(topologyEdges.localPort), isNotNull(topologyEdges.remotePort), ne(topologyEdges.localPort, ""), ne(topologyEdges.remotePort, "")));
    const usable = rawEdges.flatMap(edge => (edge.localPort && edge.remotePort ? [{ ...edge, localPort: edge.localPort, remotePort: edge.remotePort }] : []));
    const deviceIds = [...new Set(usable.flatMap(edge => [edge.sourceDeviceId, edge.targetDeviceId]))];

    const rows = deviceIds.length === 0 ? [] : await tx.select({ id: devicePorts.id, deviceId: devicePorts.deviceId, name: devicePorts.name, label: devicePorts.label }).from(devicePorts).where(inArray(devicePorts.deviceId, deviceIds));
    const ports = rows.flatMap(row => (row.deviceId ? [{ ...row, deviceId: row.deviceId }] : []));
    const portIds = ports.map(port => port.id);
    const existing = portIds.length === 0 ? [] : await tx.select({ id: cables.id, portAId: cables.portAId, portBId: cables.portBId, status: cables.status }).from(cables).where(or(inArray(cables.portAId, portIds), inArray(cables.portBId, portIds)));

    const plan = planCableSuggestions(usable, ports, existing, { now, maxAgeDays });

    const suggested = await tx.select({ id: cables.id, portAId: cables.portAId, portBId: cables.portBId }).from(cables)
      .where(and(eq(cables.status, "suggested"), inArray(cables.source, ["lldp", "lldp_inferred"])));
    const staleIds = selectStaleSuggestions(suggested, plan.supportedPairs);
    if (staleIds.length > 0) await tx.delete(cables).where(inArray(cables.id, staleIds));

    if (plan.suggestions.length > 0) {
      await tx.insert(cables).values(plan.suggestions.map(item => ({ portAId: item.portAId, portBId: item.portBId, status: "suggested", source: item.source })));
    }

    const edgeById = new Map(usable.map(edge => [edge.id, edge]));
    const nameRows = deviceIds.length === 0 ? [] : await tx.select({ id: devices.id, name: devices.name }).from(devices).where(inArray(devices.id, deviceIds));
    const names = new Map(nameRows.map(row => [row.id, row.name]));
    const cableById = new Map(existing.map(cable => [cable.id, cable]));
    const peerPortIds = plan.conflicts.flatMap(conflict => {
      const cable = cableById.get(conflict.conflictingCableId);
      if (!cable) return [];
      const own = cable.portAId === conflict.portAId || cable.portBId === conflict.portAId ? conflict.portAId : conflict.portBId;
      return [cable.portAId === own ? cable.portBId : cable.portAId];
    });
    const peerRows = peerPortIds.length === 0 ? [] : await tx.select({ id: devicePorts.id, name: devicePorts.name, deviceName: devices.name, unitLabel: rackUnits.label })
      .from(devicePorts).leftJoin(devices, eq(devices.id, devicePorts.deviceId)).leftJoin(rackUnits, eq(rackUnits.id, devicePorts.rackUnitId)).where(inArray(devicePorts.id, peerPortIds));
    const peerLabels = new Map(peerRows.map(row => [row.id, `${row.deviceName ?? row.unitLabel ?? "Patch panel"} · ${row.name}`]));

    const describe = (edgeId: string, reason: string, inferred: boolean): SuggestionRunIssue => {
      const edge = edgeById.get(edgeId);
      return {
        edgeId, reason, inferred,
        sourceDeviceId: edge?.sourceDeviceId ?? "", targetDeviceId: edge?.targetDeviceId ?? "",
        sourceDeviceName: edge ? names.get(edge.sourceDeviceId) ?? null : null, targetDeviceName: edge ? names.get(edge.targetDeviceId) ?? null : null,
        localPort: edge?.localPort ?? null, remotePort: edge?.remotePort ?? null,
      };
    };
    const conflicts = plan.conflicts.map(conflict => {
      const cable = cableById.get(conflict.conflictingCableId);
      const own = cable && (cable.portAId === conflict.portAId || cable.portBId === conflict.portAId) ? conflict.portAId : conflict.portBId;
      const peerId = cable ? (cable.portAId === own ? cable.portBId : cable.portAId) : undefined;
      return { ...describe(conflict.edgeId, conflict.reason, Boolean(edgeById.get(conflict.edgeId)?.localPortInferred)), portAId: conflict.portAId, portBId: conflict.portBId, conflictingCableId: conflict.conflictingCableId, conflictingPeer: peerId ? peerLabels.get(peerId) ?? null : null };
    });
    const unmatched = plan.unmatched.map(item => describe(item.edgeId, item.reason, item.inferred));

    const [run] = await tx.insert(cableSuggestionRuns).values({
      trigger: options.trigger, userId: options.userId ?? null, edges: plan.checkedEdges, created: plan.suggestions.length, removed: staleIds.length, conflicts, unmatched,
    }).returning({ id: cableSuggestionRuns.id });

    const history = await tx.select({ id: cableSuggestionRuns.id, createdAt: cableSuggestionRuns.createdAt }).from(cableSuggestionRuns);
    const prune = selectRunsToPrune(history, now);
    if (prune.length > 0) await tx.delete(cableSuggestionRuns).where(inArray(cableSuggestionRuns.id, prune));

    return { runId: run.id, edges: plan.checkedEdges, created: plan.suggestions.length, removed: staleIds.length, conflicts, unmatched };
  });
}
