import { and, desc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { cables, cableSuggestionRuns, devicePorts, devices, rackUnits, topologyEdges, type Database, type SuggestionRunIssue } from "@netpulse/shared";
import { loadTraceDataBulk, type TraceNode } from "./cable-trace.js";
import { createCableTracer, type TraceCable } from "./racks.js";
import { issueSignature, RUN_RETENTION_COUNT, RUN_RETENTION_DAYS } from "./cable-suggestion-runs.js";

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
  localPort: string; // empty when LLDP did not report a local port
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
  source?: string | null;
}

export type SuggestionSource = "lldp" | "lldp_inferred";

export type UnmatchedSide = "local" | "remote" | "both";

export interface PlanConflict {
  edgeId: string;
  portAId?: string;
  portBId?: string;
  reason: "port_in_use" | "confirmed_path_port_mismatch";
  conflictingCableId: string;
  peerPortId?: string;
  viaPortIds?: string[];
}

export interface SuggestionPlan {
  suggestions: Array<{ portAId: string; portBId: string; edgeId: string; source: SuggestionSource }>;
  conflicts: PlanConflict[];
  unmatched: Array<{ edgeId: string; reason: "port_not_found" | "inferred_port_unresolved" | "same_port" | "local_port_unknown"; inferred: boolean; unmatchedSide?: UnmatchedSide }>;
  confirmedViaPanel: string[];
  supportedPairs: Set<string>;
  checkedEdges: number;
}

export function unmatchedDeviceHasNoPorts(edge: { sourceDeviceId: string; targetDeviceId: string } | undefined, side: UnmatchedSide | undefined, devicesWithPorts: Set<string>): boolean {
  if (!edge || !side) return false;
  const ids = side === "remote" ? [edge.targetDeviceId] : side === "both" ? [edge.sourceDeviceId, edge.targetDeviceId] : [edge.sourceDeviceId];
  return ids.some(id => !devicesWithPorts.has(id));
}

export interface PlanOptions {
  now?: Date;
  maxAgeDays?: number;
  // Confirmed-cable graph (ports + confirmed cables) used to follow paths through patch panels.
  trace?: { ports: TraceNode[]; cables: TraceCable[] };
}

export function portOrNull(port: string | null | undefined) {
  return port && port.trim() ? port : null;
}

export function pairKey(a: string, b: string) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

interface ConfirmedPath {
  end: TraceNode;
  complete: boolean;
  via: string[];
  cableId: string;
}

export function planCableSuggestions(edges: SuggestionEdge[], ports: SuggestionPort[], cables: SuggestionCable[], options: PlanOptions = {}): SuggestionPlan {
  const now = (options.now ?? new Date()).getTime();
  const maxAgeMs = (options.maxAgeDays ?? SUGGESTION_EDGE_MAX_AGE_DAYS) * DAY_MS;
  const fresh = edges.filter(edge => now - edge.lastSeenAt.getTime() <= maxAgeMs)
    .sort((a, b) => Number(Boolean(a.localPortInferred)) - Number(Boolean(b.localPortInferred)));
  const plan: SuggestionPlan = { suggestions: [], conflicts: [], unmatched: [], confirmedViaPanel: [], supportedPairs: new Set(), checkedEdges: fresh.length };
  const knownPairs = new Map(cables.map(cable => [pairKey(cable.portAId, cable.portBId), cable]));
  const byName = new Map<string, SuggestionPort>();
  const byLabel = new Map<string, SuggestionPort>();
  for (const port of ports) {
    const name = `${port.deviceId}:${normalizePortName(port.name)}`;
    if (!byName.has(name)) byName.set(name, port);
    if (port.label) {
      const label = `${port.deviceId}:${normalizePortName(port.label)}`;
      if (!byLabel.has(label)) byLabel.set(label, port);
    }
  }
  const findPort = (deviceId: string, name: string) => {
    const key = `${deviceId}:${normalizePortName(name)}`;
    return byName.get(key) ?? byLabel.get(key);
  };
  const confirmedByPort = new Map<string, string>();
  for (const cable of cables) {
    if (cable.status === "confirmed") { confirmedByPort.set(cable.portAId, cable.id); confirmedByPort.set(cable.portBId, cable.id); }
  }

  const traceNodes = new Map((options.trace?.ports ?? []).map(node => [node.id, node]));
  const traceFrom = options.trace && createCableTracer(options.trace.ports, options.trace.cables);
  const traceCache = new Map<string, ConfirmedPath | null>();
  const confirmedPath = (portId: string): ConfirmedPath | null => {
    if (!traceFrom || !confirmedByPort.has(portId)) return null;
    if (!traceCache.has(portId)) {
      const result = traceFrom(portId);
      const end = traceNodes.get(result.endPortId);
      const via = result.hops.slice(1).flatMap(hop => (traceNodes.get(hop.portId)?.deviceId === null ? [hop.portId] : []));
      traceCache.set(portId, end ? { end, complete: result.complete, via, cableId: confirmedByPort.get(portId) ?? "" } : null);
    }
    return traceCache.get(portId) ?? null;
  };
  const pathConflict = (edgeId: string, local: SuggestionPort | undefined, remote: SuggestionPort | undefined, path: ConfirmedPath, reason: PlanConflict["reason"]): PlanConflict =>
    ({ edgeId, portAId: local?.id, portBId: remote?.id, reason, conflictingCableId: path.cableId, peerPortId: path.end.id, viaPortIds: path.via });

  for (const edge of fresh) {
    const inferred = Boolean(edge.localPortInferred);
    if (!edge.localPort.trim()) { plan.unmatched.push({ edgeId: edge.id, reason: "local_port_unknown", inferred: false }); continue; }
    const local = findPort(edge.sourceDeviceId, edge.localPort);
    const remote = findPort(edge.targetDeviceId, edge.remotePort);
    if (!local || !remote) {
      const found = local ?? remote;
      const neighbor = local ? edge.targetDeviceId : edge.sourceDeviceId;
      const path = found ? confirmedPath(found.id) : null;
      if (path?.complete && path.end.deviceId === neighbor) {
        plan.conflicts.push(pathConflict(edge.id, local, remote, path, "confirmed_path_port_mismatch"));
        continue;
      }
      plan.unmatched.push({ edgeId: edge.id, reason: !local && inferred ? "inferred_port_unresolved" : "port_not_found", inferred, unmatchedSide: !local && !remote ? "both" : !local ? "local" : "remote" });
      continue;
    }
    if (local.id === remote.id) { plan.unmatched.push({ edgeId: edge.id, reason: "same_port", inferred }); continue; }

    const key = pairKey(local.id, remote.id);
    const known = knownPairs.get(key);
    const pendingSuggestion = known?.status === "suggested" && (known.source === undefined || known.source === "lldp" || known.source === "lldp_inferred");
    if (known && !pendingSuggestion) { plan.supportedPairs.add(key); continue; }
    const conflictingCableId = confirmedByPort.get(local.id) ?? confirmedByPort.get(remote.id);
    const paths = [{ path: confirmedPath(local.id), wantedPort: remote.id, wantedDevice: edge.targetDeviceId }, { path: confirmedPath(remote.id), wantedPort: local.id, wantedDevice: edge.sourceDeviceId }]
      .flatMap(item => (item.path ? [{ ...item, path: item.path }] : []));
    if (conflictingCableId && paths.length > 0) {
      const complete = paths.filter(item => item.path.complete);
      if (complete.some(item => item.path.end.id === item.wantedPort)) { plan.confirmedViaPanel.push(edge.id); continue; }
      const sameDevice = complete.find(item => item.path.end.deviceId === item.wantedDevice);
      if (sameDevice) { plan.conflicts.push(pathConflict(edge.id, local, remote, sameDevice.path, "confirmed_path_port_mismatch")); continue; }
      plan.conflicts.push(pathConflict(edge.id, local, remote, paths[0].path, "port_in_use"));
      continue;
    }
    if (!conflictingCableId) plan.supportedPairs.add(key);
    if (known) {
      if (conflictingCableId) plan.conflicts.push({ edgeId: edge.id, portAId: local.id, portBId: remote.id, reason: "port_in_use", conflictingCableId });
      continue;
    }
    if (conflictingCableId) {
      plan.conflicts.push({ edgeId: edge.id, portAId: local.id, portBId: remote.id, reason: "port_in_use", conflictingCableId });
      continue;
    }
    knownPairs.set(key, { id: "", portAId: local.id, portBId: remote.id, status: "suggested", source: inferred ? "lldp_inferred" : "lldp" });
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
  runId: string | null;
  edges: number;
  created: number;
  removed: number;
  conflicts: SuggestionRunIssue[];
  unmatched: SuggestionRunIssue[];
  confirmedViaPanel: number;
}

export const SUGGESTION_RUN_LOCK_KEY = 7_203_150_001;

export async function generateCableSuggestions(db: Database, options: SuggestionRunOptions): Promise<SuggestionRunResult> {
  const maxAgeDays = options.maxAgeDays ?? SUGGESTION_EDGE_MAX_AGE_DAYS;
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(${sql.raw(String(SUGGESTION_RUN_LOCK_KEY))})`);
    const now = new Date();
    const rawEdges = await tx.select({ id: topologyEdges.id, sourceDeviceId: topologyEdges.sourceDeviceId, targetDeviceId: topologyEdges.targetDeviceId, localPort: topologyEdges.localPort, remotePort: topologyEdges.remotePort, lastSeenAt: topologyEdges.lastSeenAt, localPortInferred: topologyEdges.localPortInferred })
      .from(topologyEdges).where(and(eq(topologyEdges.discoveryMethod, "lldp"), isNotNull(topologyEdges.remotePort), ne(topologyEdges.remotePort, "")));
    const usable = rawEdges.flatMap(edge => (edge.remotePort ? [{ ...edge, localPort: edge.localPort ?? "", remotePort: edge.remotePort }] : []));
    const deviceIds = [...new Set(usable.flatMap(edge => [edge.sourceDeviceId, edge.targetDeviceId]))];

    const rows = deviceIds.length === 0 ? [] : await tx.select({ id: devicePorts.id, deviceId: devicePorts.deviceId, name: devicePorts.name, label: devicePorts.label }).from(devicePorts).where(inArray(devicePorts.deviceId, deviceIds));
    const ports = rows.flatMap(row => (row.deviceId ? [{ ...row, deviceId: row.deviceId }] : []));
    const portIds = ports.map(port => port.id);
    const portIdArray = sql`${sql.param(portIds)}::uuid[]`;
    const existing = portIds.length === 0 ? [] : await tx.select({ id: cables.id, portAId: cables.portAId, portBId: cables.portBId, status: cables.status, source: cables.source }).from(cables)
      .where(sql`${cables.portAId} = any(${portIdArray}) or ${cables.portBId} = any(${portIdArray})`);

    const portIdSet = new Set(portIds);
    const confirmedPortIds = [...new Set(existing.filter(cable => cable.status === "confirmed").flatMap(cable => [cable.portAId, cable.portBId]))].filter(id => portIdSet.has(id));
    const trace = confirmedPortIds.length === 0 ? { ports: [], cables: [] } : await loadTraceDataBulk(tx, confirmedPortIds);

    const plan = planCableSuggestions(usable, ports, existing, { now, maxAgeDays, trace });

    const suggested = await tx.select({ id: cables.id, portAId: cables.portAId, portBId: cables.portBId }).from(cables)
      .where(and(eq(cables.status, "suggested"), inArray(cables.source, ["lldp", "lldp_inferred"])));
    const staleIds = selectStaleSuggestions(suggested, plan.supportedPairs);
    const removedRows = staleIds.length === 0 ? [] : await tx.delete(cables)
      .where(and(sql`${cables.id} = any(${sql.param(staleIds)}::uuid[])`, eq(cables.status, "suggested"), inArray(cables.source, ["lldp", "lldp_inferred"])))
      .returning({ id: cables.id });
    const removed = removedRows.length;

    for (let index = 0; index < plan.suggestions.length; index += 1000) {
      await tx.insert(cables).values(plan.suggestions.slice(index, index + 1000)
        .map(item => ({ portAId: item.portAId, portBId: item.portBId, status: "suggested", source: item.source })));
    }

    const edgeById = new Map(usable.map(edge => [edge.id, edge]));
    const nameRows = deviceIds.length === 0 ? [] : await tx.select({ id: devices.id, name: devices.name }).from(devices).where(inArray(devices.id, deviceIds));
    const names = new Map(nameRows.map(row => [row.id, row.name]));
    const traceNodes = new Map(trace.ports.map(node => [node.id, node]));
    const labelUnitIds = [...new Set(plan.conflicts.flatMap(conflict => [conflict.peerPortId, ...(conflict.viaPortIds ?? [])]).flatMap(id => { const unit = id ? traceNodes.get(id)?.rackUnitId : null; return unit ? [unit] : []; }))];
    const unitRows = labelUnitIds.length === 0 ? [] : await tx.select({ id: rackUnits.id, label: rackUnits.label }).from(rackUnits).where(inArray(rackUnits.id, labelUnitIds));
    const unitLabels = new Map(unitRows.map(row => [row.id, row.label]));
    const peerDeviceNameIds = [...new Set(plan.conflicts.flatMap(conflict => { const id = conflict.peerPortId ? traceNodes.get(conflict.peerPortId)?.deviceId : null; return id && !names.has(id) ? [id] : []; }))];
    const peerNameRows = peerDeviceNameIds.length === 0 ? [] : await tx.select({ id: devices.id, name: devices.name }).from(devices).where(inArray(devices.id, peerDeviceNameIds));
    for (const row of peerNameRows) names.set(row.id, row.name);
    const unitLabelOf = (portId: string) => { const unit = traceNodes.get(portId)?.rackUnitId; return (unit ? unitLabels.get(unit) : null) ?? "Patch panel"; };
    const portLabel = (portId: string) => {
      const node = traceNodes.get(portId);
      if (!node) return null;
      return `${(node.deviceId ? names.get(node.deviceId) : null) ?? unitLabelOf(portId)} · ${node.name}`;
    };

    const describe = (edgeId: string, reason: string, inferred: boolean): SuggestionRunIssue => {
      const edge = edgeById.get(edgeId);
      return {
        edgeId, reason, inferred,
        sourceDeviceId: edge?.sourceDeviceId ?? "", targetDeviceId: edge?.targetDeviceId ?? "",
        sourceDeviceName: edge ? names.get(edge.sourceDeviceId) ?? null : null, targetDeviceName: edge ? names.get(edge.targetDeviceId) ?? null : null,
        localPort: portOrNull(edge?.localPort), remotePort: portOrNull(edge?.remotePort),
      };
    };
    const conflicts = plan.conflicts.map(conflict => {
      const peer = conflict.peerPortId ? traceNodes.get(conflict.peerPortId) : undefined;
      const via = [...new Set((conflict.viaPortIds ?? []).filter(id => id !== conflict.peerPortId).map(unitLabelOf))];
      return {
        ...describe(conflict.edgeId, conflict.reason, Boolean(edgeById.get(conflict.edgeId)?.localPortInferred)),
        ...(conflict.portAId ? { portAId: conflict.portAId } : {}), ...(conflict.portBId ? { portBId: conflict.portBId } : {}),
        conflictingCableId: conflict.conflictingCableId,
        conflictingPeer: conflict.peerPortId ? portLabel(conflict.peerPortId) : null,
        conflictingPeerDeviceId: peer?.deviceId ?? null,
        ...(via.length > 0 ? { conflictingVia: via } : {}),
      };
    });
    const devicesWithPorts = new Set(ports.map(port => port.deviceId));
    const unmatched = plan.unmatched.map(item => {
      const deviceHasNoPorts = unmatchedDeviceHasNoPorts(edgeById.get(item.edgeId), item.unmatchedSide, devicesWithPorts);
      return { ...describe(item.edgeId, item.reason, item.inferred), ...(item.unmatchedSide ? { unmatchedSide: item.unmatchedSide } : {}), ...(deviceHasNoPorts ? { deviceHasNoPorts } : {}) };
    });

    let runId: string | null = null;
    let skip = false;
    if (options.trigger === "auto" && plan.suggestions.length === 0 && removed === 0) {
      const [last] = await tx.select({ conflicts: cableSuggestionRuns.conflicts, unmatched: cableSuggestionRuns.unmatched }).from(cableSuggestionRuns)
        .where(eq(cableSuggestionRuns.trigger, "auto")).orderBy(desc(cableSuggestionRuns.createdAt), desc(cableSuggestionRuns.id)).limit(1);
      skip = Boolean(last) && issueSignature(last.conflicts, last.unmatched) === issueSignature(conflicts, unmatched);
    }
    if (!skip) {
      const [run] = await tx.insert(cableSuggestionRuns).values({
        trigger: options.trigger, userId: options.userId ?? null, edges: plan.checkedEdges, created: plan.suggestions.length, removed, conflicts, unmatched,
      }).returning({ id: cableSuggestionRuns.id });
      runId = run.id;
    }

    await tx.execute(sql`delete from cable_suggestion_runs where created_at < now() - make_interval(days => ${RUN_RETENTION_DAYS})`);
    for (const trigger of ["manual", "auto"]) {
      await tx.execute(sql`delete from cable_suggestion_runs where trigger = ${trigger} and id not in (select id from cable_suggestion_runs where trigger = ${trigger} order by created_at desc, id desc limit ${RUN_RETENTION_COUNT})`);
    }

    return { runId, edges: plan.checkedEdges, created: plan.suggestions.length, removed, conflicts, unmatched, confirmedViaPanel: plan.confirmedViaPanel.length };
  });
}
