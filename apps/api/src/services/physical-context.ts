import { and, eq, inArray, or, type SQL } from "drizzle-orm";
import { cables, devicePorts, devices, rackUnits, racks, type Database } from "@netpulse/shared";
import { traceCablePath } from "./racks.js";

// ─── Types ───────────────────────────────────────────

export interface PhysicalLimits {
  maxDevices: number;
  maxPortsPerDevice: number;
  maxNeighbors: number;
}

export const DEFAULT_PHYSICAL_LIMITS: PhysicalLimits = { maxDevices: 8, maxPortsPerDevice: 6, maxNeighbors: 8 };

export interface FarEndDevice {
  kind: "device";
  name: string;
  portName: string;
  location?: string;
  status?: string;
}

export type FarEnd = FarEndDevice | { kind: "restricted" } | { kind: "unconnected" };

export interface PortContext {
  name: string;
  via: { panel: string; ports: string[] }[];
  far: FarEnd;
}

export interface NeighborContext {
  name: string;
  status?: string;
}

export interface DeviceContext {
  name: string;
  type: string;
  location?: string;
  ports: PortContext[];
  neighbors: NeighborContext[];
}

export interface PhysicalContextInput {
  devices: DeviceContext[];
}

export interface PhysDevice { id: string; name: string; type: string; status: string; location: string | null }
export interface PhysRack { id: string; name: string; site: string | null; room: string | null }
export interface PhysUnit { id: string; rackId: string; deviceId: string | null; kind: string; label: string | null; startUnit: number; heightUnits: number; face: string }
export interface PhysPort { id: string; name: string; deviceId: string | null; rackUnitId: string | null; pairedPortId: string | null }
export interface PhysCable { id: string; portAId: string; portBId: string }

export interface PhysicalData {
  devices: PhysDevice[];
  racks: PhysRack[];
  units: PhysUnit[];
  ports: PhysPort[];
  cables: PhysCable[];
}

export interface PhysicalScope { userDeviceIds?: string[] | null }

// ─── Scope filtering (pure) ──────────────────────────

export function isDeviceVisible(visibleIds: ReadonlySet<string> | null, deviceId: string | null | undefined): deviceId is string {
  return !!deviceId && (visibleIds === null || visibleIds.has(deviceId));
}

function toVisibleSet(scope: PhysicalScope): ReadonlySet<string> | null {
  return scope.userDeviceIds === null ? null : new Set(scope.userDeviceIds ?? []);
}

function unitRange(unit: Pick<PhysUnit, "startUnit" | "heightUnits">) {
  const end = unit.startUnit + unit.heightUnits - 1;
  return end > unit.startUnit ? `U${unit.startUnit}–U${end}` : `U${unit.startUnit}`;
}

function shortRackLocation(rack: PhysRack | undefined, unit: PhysUnit | undefined) {
  return rack && unit ? `Rack ${rack.name} ${unitRange(unit)}` : undefined;
}

/**
 * Turns raw rows into per-device context. A device outside `visibleIds` never contributes its
 * name, port, status or rack position: as a cable far end it becomes `restricted`, as a rack neighbour it is dropped.
 */
export function resolvePhysicalContext(data: PhysicalData, targetIds: string[], visibleIds: ReadonlySet<string> | null): PhysicalContextInput {
  const deviceById = new Map(data.devices.map(device => [device.id, device]));
  const rackById = new Map(data.racks.map(rack => [rack.id, rack]));
  const unitById = new Map(data.units.map(unit => [unit.id, unit]));
  const unitByDevice = new Map(data.units.filter(unit => unit.deviceId).map(unit => [unit.deviceId as string, unit]));
  const portById = new Map(data.ports.map(port => [port.id, port]));
  const tracePorts = data.ports.map(port => ({ id: port.id, pairedPortId: port.pairedPortId }));

  const resolved: DeviceContext[] = [];
  for (const id of targetIds) {
    const device = deviceById.get(id);
    if (!device || !isDeviceVisible(visibleIds, id)) continue;

    const unit = unitByDevice.get(id);
    const rack = unit ? rackById.get(unit.rackId) : undefined;
    let location: string | undefined;
    if (unit && rack) {
      const parts = [rack.site, rack.room, `Rack ${rack.name}, ${unitRange(unit)} (${unit.face})`].filter((part): part is string => !!part);
      location = parts.join(" · ");
    } else if (device.location) location = device.location;

    const ownPorts = data.ports.filter(port => port.deviceId === id);
    const ports: PortContext[] = ownPorts.map(port => {
      const trace = traceCablePath(port.id, tracePorts, data.cables);
      if (trace.hops.length < 2) return { name: port.name, via: [], far: { kind: "unconnected" } };

      const via: PortContext["via"] = [];
      for (const hop of trace.hops.slice(1)) {
        const hopPort = portById.get(hop.portId);
        if (!hopPort?.rackUnitId) continue;
        const panel = unitById.get(hopPort.rackUnitId)?.label ?? "unlabeled panel";
        const last = via[via.length - 1];
        if (last && last.panel === panel) last.ports.push(hopPort.name);
        else via.push({ panel, ports: [hopPort.name] });
      }

      const end = portById.get(trace.endPortId);
      if (!end?.deviceId || end.deviceId === id) return { name: port.name, via, far: { kind: "unconnected" } };
      const farDevice = deviceById.get(end.deviceId);
      if (!farDevice || !isDeviceVisible(visibleIds, end.deviceId)) return { name: port.name, via, far: { kind: "restricted" } };
      const farUnit = unitByDevice.get(farDevice.id);
      return { name: port.name, via, far: { kind: "device", name: farDevice.name, portName: end.name, location: shortRackLocation(farUnit && rackById.get(farUnit.rackId), farUnit), status: farDevice.status } };
    });

    const neighbors: NeighborContext[] = [];
    if (unit) {
      for (const other of data.units) {
        if (other.rackId !== unit.rackId || other.id === unit.id || !isDeviceVisible(visibleIds, other.deviceId)) continue;
        const neighbor = deviceById.get(other.deviceId);
        if (neighbor) neighbors.push({ name: neighbor.name, status: neighbor.status });
      }
      neighbors.sort((a, b) => a.name.localeCompare(b.name));
    }

    resolved.push({ name: device.name, type: device.type, location, ports, neighbors });
  }
  return { devices: resolved };
}

// ─── Formatting (pure) ───────────────────────────────

function withStatus(name: string, status?: string) {
  return status && status !== "up" && status !== "unknown" ? `${name} [${status}]` : name;
}

function formatFarEnd(far: FarEnd) {
  if (far.kind === "restricted") return "restricted device";
  if (far.kind === "unconnected") return "unconnected";
  return `${withStatus(`${far.name} ${far.portName}`, far.status)}${far.location ? ` (${far.location})` : ""}`;
}

function formatPort(port: PortContext) {
  if (port.far.kind === "unconnected" && !port.via.length) return `${port.name} → unconnected`;
  const via = port.via.map(hop => `via patch panel ${hop.panel} (${hop.ports.join("→")})`);
  return [port.name, ...via, formatFarEnd(port.far)].join(" → ");
}

function isConnected(port: PortContext) {
  return port.far.kind !== "unconnected" || port.via.length > 0;
}

function formatDevice(device: DeviceContext, limits: PhysicalLimits) {
  const sections = [`${device.name} (${device.type}): ${device.location ?? "location unknown"}`];

  if (device.ports.length) {
    const ordered = [...device.ports].sort((a, b) => Number(isConnected(b)) - Number(isConnected(a)) || a.name.localeCompare(b.name, undefined, { numeric: true }));
    const shown = ordered.slice(0, limits.maxPortsPerDevice).map(formatPort);
    const hidden = ordered.length - shown.length;
    sections.push(`Ports: ${shown.join("; ")}${hidden > 0 ? ` (+${hidden} more)` : ""}`);
  }

  if (device.neighbors.length) {
    const shown = device.neighbors.slice(0, limits.maxNeighbors).map(neighbor => withStatus(neighbor.name, neighbor.status));
    const hidden = device.neighbors.length - shown.length;
    sections.push(`Same-rack devices: ${shown.join(", ")}${hidden > 0 ? ` (+${hidden} more)` : ""}`);
  }
  return sections.join(". ");
}

function hasKnowledge(device: DeviceContext) {
  return !!device.location || device.ports.some(isConnected) || device.neighbors.length > 0;
}

export function formatPhysicalContext(input: PhysicalContextInput, limits: PhysicalLimits = DEFAULT_PHYSICAL_LIMITS): string {
  const known = input.devices.filter(hasKnowledge);
  if (!known.length) return "";
  const lines = known.slice(0, limits.maxDevices).map(device => formatDevice(device, limits));
  const hidden = known.length - lines.length;
  if (hidden > 0) lines.push(`(+${hidden} more devices)`);
  return lines.join("\n");
}

// ─── Loading ─────────────────────────────────────────

const MAX_TRACE_ROUNDS = 6;
const MAX_TARGETS = 25;

function unique<T>(values: Iterable<T | null | undefined>): T[] {
  return [...new Set([...values].filter((value): value is T => value !== null && value !== undefined))];
}

export async function loadPhysicalData(db: Database, targetIds: string[], visibleIds: ReadonlySet<string> | null): Promise<PhysicalData> {
  const empty: PhysicalData = { devices: [], racks: [], units: [], ports: [], cables: [] };
  if (!targetIds.length) return empty;

  const ownUnits = await db.select().from(rackUnits).where(inArray(rackUnits.deviceId, targetIds));
  const ownPorts = await db.select().from(devicePorts).where(inArray(devicePorts.deviceId, targetIds));

  const portMap = new Map(ownPorts.map(port => [port.id, port]));
  const cableMap = new Map<string, PhysCable>();
  let frontier = ownPorts.map(port => port.id);
  for (let round = 0; round < MAX_TRACE_ROUNDS && frontier.length; round += 1) {
    const found = await db.select({ id: cables.id, portAId: cables.portAId, portBId: cables.portBId }).from(cables)
      .where(and(eq(cables.status, "confirmed"), or(inArray(cables.portAId, frontier), inArray(cables.portBId, frontier))));
    found.forEach(cable => cableMap.set(cable.id, cable));
    const missing = unique(found.flatMap(cable => [cable.portAId, cable.portBId])).filter(id => !portMap.has(id));
    const loaded = missing.length ? await db.select().from(devicePorts).where(inArray(devicePorts.id, missing)) : [];
    loaded.forEach(port => portMap.set(port.id, port));
    const pairedMissing = unique(loaded.map(port => port.pairedPortId)).filter(id => !portMap.has(id));
    const paired = pairedMissing.length ? await db.select().from(devicePorts).where(inArray(devicePorts.id, pairedMissing)) : [];
    paired.forEach(port => portMap.set(port.id, port));
    frontier = paired.map(port => port.id);
  }

  const ports = [...portMap.values()];
  const targetRackIds = unique(ownUnits.map(unit => unit.rackId));
  const portUnitIds = unique(ports.map(port => port.rackUnitId));
  const farDeviceIds = unique(ports.map(port => port.deviceId)).filter(id => isDeviceVisible(visibleIds, id));
  const unitFilters: SQL[] = [];
  if (targetRackIds.length) unitFilters.push(inArray(rackUnits.rackId, targetRackIds));
  if (portUnitIds.length) unitFilters.push(inArray(rackUnits.id, portUnitIds));
  if (farDeviceIds.length) unitFilters.push(inArray(rackUnits.deviceId, farDeviceIds));
  const units = unitFilters.length ? await db.select().from(rackUnits).where(or(...unitFilters)) : [];

  const deviceIds = unique([...targetIds, ...ports.map(port => port.deviceId), ...units.map(unit => unit.deviceId)]).filter(id => isDeviceVisible(visibleIds, id));
  const visibleDevices = deviceIds.length
    ? await db.select({ id: devices.id, name: devices.name, type: devices.type, status: devices.status, location: devices.location }).from(devices).where(inArray(devices.id, deviceIds))
    : [];
  const rackIds = unique(units.map(unit => unit.rackId));
  const rackRows = rackIds.length ? await db.select({ id: racks.id, name: racks.name, site: racks.site, room: racks.room }).from(racks).where(inArray(racks.id, rackIds)) : [];

  return {
    devices: visibleDevices,
    racks: rackRows,
    units: [...new Map([...ownUnits, ...units].map(unit => [unit.id, unit])).values()],
    ports,
    cables: [...cableMap.values()],
  };
}

export async function loadPhysicalContext(db: Database, scope: PhysicalScope, deviceIds: string[], limits: PhysicalLimits = DEFAULT_PHYSICAL_LIMITS): Promise<string> {
  const visibleIds = toVisibleSet(scope);
  const targets = unique(deviceIds).filter(id => isDeviceVisible(visibleIds, id)).slice(0, MAX_TARGETS);
  if (!targets.length) return "";
  const data = await loadPhysicalData(db, targets, visibleIds);
  return formatPhysicalContext(resolvePhysicalContext(data, targets, visibleIds), limits);
}
