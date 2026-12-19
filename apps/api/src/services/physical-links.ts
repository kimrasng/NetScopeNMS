import { createCableTracer, type TraceCable } from "./racks.js";

// ─── Types ───────────────────────────────────────────

export interface LinkPort {
  id: string;
  name: string;
  deviceId: string | null;
  rackUnitId: string | null;
  pairedPortId: string | null;
}

export interface PhysicalLink {
  id: string;
  sourceDeviceId: string;
  targetDeviceId: string;
  sourcePort: string;
  targetPort: string;
  viaPanels: string[];
  cableCount: number;
}

// ─── Derivation ──────────────────────────────────────

export function derivePhysicalLinks(ports: LinkPort[], cables: TraceCable[], panelLabels: ReadonlyMap<string, string>): PhysicalLink[] {
  const portById = new Map(ports.map(port => [port.id, port]));
  const links = new Map<string, PhysicalLink>();
  const traceFrom = createCableTracer(ports, cables);

  for (const port of ports) {
    if (!port.deviceId) continue;
    const trace = traceFrom(port.id);
    if (!trace.complete || trace.hops.length < 2) continue;
    const end = portById.get(trace.endPortId);
    if (!end?.deviceId || end.deviceId === port.deviceId) continue;

    const [first, second] = port.id < end.id ? [port, end] : [end, port];
    const id = `${first.id}:${second.id}`;
    if (links.has(id)) continue;

    const labels: string[] = [];
    for (const hop of trace.hops) {
      const hopPort = portById.get(hop.portId);
      if (!hopPort?.rackUnitId) continue;
      const label = panelLabels.get(hopPort.rackUnitId) ?? "Patch panel";
      if (labels[labels.length - 1] !== label) labels.push(label);
    }
    const viaPanels = port.id === first.id ? labels : [...labels].reverse();

    links.set(id, {
      id,
      sourceDeviceId: first.deviceId!,
      targetDeviceId: second.deviceId!,
      sourcePort: first.name,
      targetPort: second.name,
      viaPanels,
      cableCount: trace.hops.filter(hop => hop.via === "cable").length,
    });
  }
  return [...links.values()];
}

export function filterLinksByScope(links: PhysicalLink[], allowedDeviceIds: readonly string[] | null | undefined): PhysicalLink[] {
  if (allowedDeviceIds === null) return links;
  const allowed = new Set(allowedDeviceIds ?? []);
  return links.filter(link => allowed.has(link.sourceDeviceId) && allowed.has(link.targetDeviceId));
}
