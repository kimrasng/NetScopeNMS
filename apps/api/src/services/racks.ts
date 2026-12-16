export type RackFace = "front" | "rear" | "both";

export interface UnitSpan {
  id?: string;
  startUnit: number;
  heightUnits: number;
  face: RackFace;
}

export function unitEnd(span: Pick<UnitSpan, "startUnit" | "heightUnits">) {
  return span.startUnit + span.heightUnits - 1;
}

function facesIntersect(a: RackFace, b: RackFace) {
  return a === "both" || b === "both" || a === b;
}

export function unitsOverlap(a: UnitSpan, b: UnitSpan) {
  return facesIntersect(a.face, b.face) && a.startUnit <= unitEnd(b) && b.startUnit <= unitEnd(a);
}

export function findUnitConflict(existing: UnitSpan[], candidate: UnitSpan) {
  return existing.find(span => span.id !== candidate.id && unitsOverlap(span, candidate));
}

export function fitsInRack(span: UnitSpan, totalUnits: number) {
  return span.startUnit >= 1 && unitEnd(span) <= totalUnits;
}

// ─── Cable path tracing ──────────────────────────────

export interface TracePort {
  id: string;
  pairedPortId: string | null;
}

export interface TraceCable {
  id: string;
  portAId: string;
  portBId: string;
}

export interface TraceHop {
  portId: string;
  cableId: string | null;
  via: "start" | "cable" | "patch_panel";
}

export interface TraceResult {
  hops: TraceHop[];
  endPortId: string;
  complete: boolean;
}

export function traceCablePath(startPortId: string, ports: TracePort[], cables: TraceCable[], maxHops = 64): TraceResult {
  const portById = new Map(ports.map(port => [port.id, port]));
  const cableByPort = new Map<string, TraceCable>();
  for (const cable of cables) {
    cableByPort.set(cable.portAId, cable);
    cableByPort.set(cable.portBId, cable);
  }

  const hops: TraceHop[] = [{ portId: startPortId, cableId: null, via: "start" }];
  const visited = new Set([startPortId]);
  let current = startPortId;

  while (hops.length < maxHops) {
    const cable = cableByPort.get(current);
    if (!cable) return { hops, endPortId: current, complete: false };

    const far = cable.portAId === current ? cable.portBId : cable.portAId;
    if (visited.has(far)) return { hops, endPortId: current, complete: false };
    visited.add(far);
    hops.push({ portId: far, cableId: cable.id, via: "cable" });
    current = far;

    const paired = portById.get(far)?.pairedPortId;
    if (!paired) return { hops, endPortId: current, complete: true };
    if (visited.has(paired)) return { hops, endPortId: current, complete: false };
    visited.add(paired);
    hops.push({ portId: paired, cableId: null, via: "patch_panel" });
    current = paired;
  }
  return { hops, endPortId: current, complete: false };
}

// ─── Patch panel port generation ─────────────────────

export interface GeneratedPanelPort {
  key: string;
  name: string;
  side: "front" | "rear";
  pairKey: string;
}

export function generatePatchPanelPorts(count: number): GeneratedPanelPort[] {
  const ports: GeneratedPanelPort[] = [];
  for (let index = 1; index <= count; index += 1) {
    ports.push({ key: `front-${index}`, name: `${index}F`, side: "front", pairKey: `rear-${index}` });
    ports.push({ key: `rear-${index}`, name: `${index}R`, side: "rear", pairKey: `front-${index}` });
  }
  return ports;
}
