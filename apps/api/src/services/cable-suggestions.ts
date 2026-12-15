import { and, eq, inArray, isNotNull, ne, or } from "drizzle-orm";
import { cables, devicePorts, topologyEdges, type Database } from "@netpulse/shared";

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

export interface SuggestionEdge {
  id: string;
  sourceDeviceId: string;
  targetDeviceId: string;
  localPort: string;
  remotePort: string;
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

export interface SuggestionPlan {
  suggestions: Array<{ portAId: string; portBId: string; edgeId: string }>;
  conflicts: Array<{ edgeId: string; portAId: string; portBId: string; reason: "port_in_use" }>;
  unmatched: Array<{ edgeId: string; reason: "port_not_found" | "same_port" }>;
}

function findPort(ports: SuggestionPort[], deviceId: string, name: string) {
  const wanted = normalizePortName(name);
  const candidates = ports.filter(port => port.deviceId === deviceId);
  return candidates.find(port => normalizePortName(port.name) === wanted)
    ?? candidates.find(port => port.label && normalizePortName(port.label) === wanted);
}

export function planCableSuggestions(edges: SuggestionEdge[], ports: SuggestionPort[], cables: SuggestionCable[]): SuggestionPlan {
  const plan: SuggestionPlan = { suggestions: [], conflicts: [], unmatched: [] };
  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const knownPairs = new Set(cables.map(cable => pairKey(cable.portAId, cable.portBId)));
  const confirmedPorts = new Set(cables.filter(cable => cable.status === "confirmed").flatMap(cable => [cable.portAId, cable.portBId]));

  for (const edge of edges) {
    const local = findPort(ports, edge.sourceDeviceId, edge.localPort);
    const remote = findPort(ports, edge.targetDeviceId, edge.remotePort);
    if (!local || !remote) { plan.unmatched.push({ edgeId: edge.id, reason: "port_not_found" }); continue; }
    if (local.id === remote.id) { plan.unmatched.push({ edgeId: edge.id, reason: "same_port" }); continue; }

    const key = pairKey(local.id, remote.id);
    if (knownPairs.has(key)) continue;
    if (confirmedPorts.has(local.id) || confirmedPorts.has(remote.id)) {
      plan.conflicts.push({ edgeId: edge.id, portAId: local.id, portBId: remote.id, reason: "port_in_use" });
      continue;
    }
    knownPairs.add(key);
    plan.suggestions.push({ portAId: local.id, portBId: remote.id, edgeId: edge.id });
  }
  return plan;
}

// ─── Persistence ─────────────────────────────────────

export interface SuggestionRunResult {
  edges: number;
  created: number;
  conflicts: SuggestionPlan["conflicts"];
  unmatched: SuggestionPlan["unmatched"];
}

export async function generateCableSuggestions(db: Database): Promise<SuggestionRunResult> {
  return db.transaction(async tx => {
    const edges = await tx.select({ id: topologyEdges.id, sourceDeviceId: topologyEdges.sourceDeviceId, targetDeviceId: topologyEdges.targetDeviceId, localPort: topologyEdges.localPort, remotePort: topologyEdges.remotePort })
      .from(topologyEdges).where(and(eq(topologyEdges.discoveryMethod, "lldp"), isNotNull(topologyEdges.localPort), isNotNull(topologyEdges.remotePort), ne(topologyEdges.localPort, ""), ne(topologyEdges.remotePort, "")));
    const usable = edges.flatMap(edge => (edge.localPort && edge.remotePort ? [{ ...edge, localPort: edge.localPort, remotePort: edge.remotePort }] : []));
    const deviceIds = [...new Set(usable.flatMap(edge => [edge.sourceDeviceId, edge.targetDeviceId]))];
    if (deviceIds.length === 0) return { edges: 0, created: 0, conflicts: [], unmatched: [] };

    const rows = await tx.select({ id: devicePorts.id, deviceId: devicePorts.deviceId, name: devicePorts.name, label: devicePorts.label }).from(devicePorts).where(inArray(devicePorts.deviceId, deviceIds));
    const ports = rows.flatMap(row => (row.deviceId ? [{ ...row, deviceId: row.deviceId }] : []));
    const portIds = ports.map(port => port.id);
    const existing = portIds.length === 0 ? [] : await tx.select({ id: cables.id, portAId: cables.portAId, portBId: cables.portBId, status: cables.status }).from(cables).where(or(inArray(cables.portAId, portIds), inArray(cables.portBId, portIds)));

    const plan = planCableSuggestions(usable, ports, existing);
    if (plan.suggestions.length > 0) {
      await tx.insert(cables).values(plan.suggestions.map(item => ({ portAId: item.portAId, portBId: item.portBId, status: "suggested", source: "lldp" })));
    }
    return { edges: usable.length, created: plan.suggestions.length, conflicts: plan.conflicts, unmatched: plan.unmatched };
  });
}
