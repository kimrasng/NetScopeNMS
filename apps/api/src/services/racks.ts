export type RackFace = "front" | "rear" | "both";
export type RackSlot = "full" | "left" | "right";

export interface UnitSpan {
  id?: string;
  startUnit: number;
  heightUnits: number;
  face: RackFace;
  slot?: RackSlot;
}

export function unitEnd(span: Pick<UnitSpan, "startUnit" | "heightUnits">) {
  return span.startUnit + span.heightUnits - 1;
}

function facesIntersect(a: RackFace, b: RackFace) {
  return a === "both" || b === "both" || a === b;
}

// Rows from databases migrated before the slot column may omit it; they acted as full-width units.
function slotsIntersect(a?: RackSlot, b?: RackSlot) {
  const left = a ?? "full";
  const right = b ?? "full";
  return left === "full" || right === "full" || left === right;
}

export function unitsOverlap(a: UnitSpan, b: UnitSpan) {
  return facesIntersect(a.face, b.face) && slotsIntersect(a.slot, b.slot) && a.startUnit <= unitEnd(b) && b.startUnit <= unitEnd(a);
}

export function findUnitConflict(existing: UnitSpan[], candidate: UnitSpan) {
  return existing.find(span => span.id !== candidate.id && unitsOverlap(span, candidate));
}

export function occupiedMessage(span: Pick<UnitSpan, "startUnit" | "heightUnits">, by = "") {
  const end = unitEnd(span);
  const subject = end === span.startUnit ? `Unit ${span.startUnit} is` : `Units ${span.startUnit}-${end} are`;
  return `${subject} already occupied${by}`;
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

export function createCableTracer(ports: TracePort[], cables: TraceCable[]) {
  const portById = new Map(ports.map(port => [port.id, port]));
  const cableByPort = new Map<string, TraceCable>();
  for (const cable of cables) {
    cableByPort.set(cable.portAId, cable);
    cableByPort.set(cable.portBId, cable);
  }

  return (startPortId: string, maxHops = 64): TraceResult => {
    const hops: TraceHop[] = [{ portId: startPortId, cableId: null, via: "start" }];
    let visited: Set<string> | undefined;
    let current = startPortId;

    while (hops.length < maxHops) {
      const cable = cableByPort.get(current);
      if (!cable) return { hops, endPortId: current, complete: false };

      const far = cable.portAId === current ? cable.portBId : cable.portAId;
      if (far === startPortId || visited?.has(far)) return { hops, endPortId: current, complete: false };
      hops.push({ portId: far, cableId: cable.id, via: "cable" });
      current = far;

      const paired = portById.get(far)?.pairedPortId;
      if (!paired) return { hops, endPortId: current, complete: true };
      visited ??= new Set([startPortId]);
      visited.add(far);
      if (visited.has(paired)) return { hops, endPortId: current, complete: false };
      visited.add(paired);
      hops.push({ portId: paired, cableId: null, via: "patch_panel" });
      current = paired;
    }
    return { hops, endPortId: current, complete: false };
  };
}

export function traceCablePath(startPortId: string, ports: TracePort[], cables: TraceCable[], maxHops = 64): TraceResult {
  return createCableTracer(ports, cables)(startPortId, maxHops);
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

// ─── Unique violations ───────────────────────────────

function readString(value: unknown, key: string): string | undefined {
  if (typeof value !== "object" || value === null || !(key in value)) return undefined;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "string" ? field : undefined;
}

export function isUniqueViolation(error: unknown, constraint: string): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth++) {
    const name = readString(current, "constraint_name") ?? readString(current, "constraint");
    if (readString(current, "code") === "23505" && name === constraint) return true;
    current = typeof current === "object" ? (current as { cause?: unknown }).cause : undefined;
  }
  return false;
}

export const RACK_NAME_UNIQUE_CONSTRAINT = "racks_site_room_name_unique";
export const DUPLICATE_RACK_MESSAGE = "A rack with this name already exists in the same site and room";
