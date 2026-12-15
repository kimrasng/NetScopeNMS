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
