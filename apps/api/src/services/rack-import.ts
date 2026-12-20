import { findUnitConflict, fitsInRack, occupiedMessage, type RackFace, type UnitSpan } from "./racks.js";

export type ImportKind = "placements" | "cables";
export type RowStatus = "create" | "skip" | "error";
export type UnitKind = "device" | "patch_panel" | "pdu" | "blank" | "other" | "reserved";
export type UnitSlot = "full" | "left" | "right";

export const MAX_IMPORT_ROWS = 5000;
export const MAX_CSV_LENGTH = 1_000_000;
export const PLACEMENT_COLUMNS = ["rack", "site", "room", "total_units", "start_unit", "height_units", "face", "slot", "kind", "device", "label", "ports"] as const;
export const PLACEMENT_REQUIRED = ["rack", "start_unit"] as const;
export const CABLE_COLUMNS = ["a_device", "a_port", "b_device", "b_port", "cable_type", "color", "label_id", "length_m"] as const;
export const CABLE_REQUIRED = ["a_device", "a_port", "b_device", "b_port"] as const;

const UNIT_KINDS: readonly UnitKind[] = ["device", "patch_panel", "pdu", "blank", "other", "reserved"];
const FACES: readonly RackFace[] = ["front", "rear", "both"];
const SLOTS: readonly string[] = ["full", "left", "right"];

// ─── CSV parsing ─────────────────────────────────────

export interface CsvRecord {
  line: number;
  fields: string[];
}

export interface CsvRow {
  line: number;
  values: Record<string, string>;
}

export type CsvTableResult = { rows: CsvRow[]; error?: undefined } | { rows?: undefined; error: string };

export function parseCsv(input: string): { records: CsvRecord[]; error?: undefined } | { records?: undefined; error: string } {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  let quoteLine = 1;

  const endField = () => { fields.push(field); field = ""; quoted = false; };
  const endRecord = () => {
    endField();
    const blank = fields.length === 1 && fields[0] === "" && !quoted;
    if (!blank) records.push({ line: recordLine, fields });
    fields = [];
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inQuotes) {
      if (char === "\"") {
        if (text[index + 1] === "\"") { field += "\""; index += 1; }
        else inQuotes = false;
      } else {
        if (char === "\n") line += 1;
        field += char;
      }
      continue;
    }
    if (char === "\"" && field === "" && !quoted) { inQuotes = true; quoted = true; quoteLine = line; continue; }
    if (char === ",") { endField(); continue; }
    if (char === "\r" || char === "\n") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      endRecord();
      line += 1;
      recordLine = line;
      continue;
    }
    field += char;
  }
  if (inQuotes) return { error: `Unterminated quoted field starting on line ${quoteLine}` };
  if (field !== "" || quoted || fields.length > 0) endRecord();
  return { records };
}

function normalizeHeader(value: string) {
  return value.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

export function parseCsvTable(text: string, required: readonly string[], known: readonly string[], maxRows = MAX_IMPORT_ROWS): CsvTableResult {
  const parsed = parseCsv(text);
  if (parsed.error !== undefined) return { error: parsed.error };
  const [header, ...body] = parsed.records;
  if (!header) return { error: "The CSV is empty" };

  const columns = new Map<string, number>();
  header.fields.forEach((name, index) => {
    const key = normalizeHeader(name);
    if (known.includes(key) && !columns.has(key)) columns.set(key, index);
  });
  const missing = required.filter(name => !columns.has(name));
  if (missing.length > 0) return { error: `Missing required column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}` };

  const rows: CsvRow[] = [];
  for (const record of body) {
    const values: Record<string, string> = {};
    for (const [name, index] of columns) values[name] = (record.fields[index] ?? "").trim();
    if (Object.values(values).every(value => value === "")) continue;
    rows.push({ line: record.line, values });
  }
  if (rows.length === 0) return { error: "The CSV has no data rows" };
  if (rows.length > maxRows) return { error: `Too many rows (maximum ${maxRows})` };
  return { rows };
}

export function parseImportCsv(kind: ImportKind, text: string): CsvTableResult {
  return kind === "placements"
    ? parseCsvTable(text, PLACEMENT_REQUIRED, PLACEMENT_COLUMNS)
    : parseCsvTable(text, CABLE_REQUIRED, CABLE_COLUMNS);
}

// ─── Shared plan types ───────────────────────────────

export interface PlanRow<A> {
  line: number;
  status: RowStatus;
  message?: string;
  data: Record<string, string>;
  action?: A;
}

export interface DeviceSnapshot {
  id: string;
  name: string;
  ip: string;
}

export type DeviceResolution = { device: DeviceSnapshot; error?: undefined } | { device?: undefined; error: string };

export function createDeviceResolver(devices: DeviceSnapshot[]) {
  const byName = new Map<string, DeviceSnapshot[]>();
  const byIp = new Map<string, DeviceSnapshot[]>();
  for (const device of devices) {
    byName.set(device.name, [...(byName.get(device.name) ?? []), device]);
    byIp.set(device.ip, [...(byIp.get(device.ip) ?? []), device]);
  }
  return (token: string): DeviceResolution => {
    for (const [index, label] of [[byName, "name"], [byIp, "IP address"]] as const) {
      const matches = index.get(token) ?? [];
      if (matches.length === 1) return { device: matches[0] };
      if (matches.length > 1) return { error: `Several devices match ${label} "${token}"` };
    }
    return { error: `Device "${token}" was not found or is not accessible` };
  };
}

function wholeNumber(value: string): number | null {
  return /^\d{1,9}$/.test(value) ? Number(value) : null;
}

function rackLabel(site: string | null, room: string | null, name: string) {
  return [site, room, name].filter(Boolean).join(" / ");
}

// ─── Placement planning ──────────────────────────────

export interface RackSnapshot {
  id: string;
  name: string;
  site: string | null;
  room: string | null;
  totalUnits: number;
}

export interface UnitSnapshot {
  id: string;
  rackId: string;
  deviceId: string | null;
  startUnit: number;
  heightUnits: number;
  face: RackFace;
  slot: UnitSlot;
}

export interface PlacementSnapshot {
  racks: RackSnapshot[];
  units: UnitSnapshot[];
  devices: DeviceSnapshot[];
}

export interface RackSpec {
  key: string;
  name: string;
  site: string | null;
  room: string | null;
  totalUnits: number;
}

export interface PlacementAction {
  rackKey: string;
  rackId: string | null;
  kind: UnitKind;
  deviceId: string | null;
  label: string | null;
  startUnit: number;
  heightUnits: number;
  face: RackFace;
  slot: UnitSlot;
  ports: number | null;
}

export interface PlacementPlan {
  rows: PlanRow<PlacementAction>[];
  newRacks: string[];
  racksToCreate: RackSpec[];
}

interface RackState {
  id: string | null;
  totalUnits: number;
  spans: UnitSpan[];
}

function rackKey(site: string | null, room: string | null, name: string) {
  return JSON.stringify([site, room, name]);
}

export function planPlacements(rows: CsvRow[], snapshot: PlacementSnapshot): PlacementPlan {
  const resolveDevice = createDeviceResolver(snapshot.devices);
  const existing = new Map<string, RackSnapshot[]>();
  for (const rack of snapshot.racks) {
    const key = rackKey(rack.site, rack.room, rack.name);
    existing.set(key, [...(existing.get(key) ?? []), rack]);
  }
  const spansByRack = new Map<string, UnitSpan[]>();
  const placed = new Map<string, string>();
  for (const unit of snapshot.units) {
    spansByRack.set(unit.rackId, [...(spansByRack.get(unit.rackId) ?? []), { id: unit.id, startUnit: unit.startUnit, heightUnits: unit.heightUnits, face: unit.face, slot: unit.slot }]);
    if (unit.deviceId) placed.set(unit.deviceId, "a rack");
  }

  const states = new Map<string, RackState>();
  const racksToCreate: RackSpec[] = [];
  const newRacks: string[] = [];
  const plan: PlanRow<PlacementAction>[] = [];

  for (const row of rows) {
    const v = row.values;
    const fail = (message: string) => { plan.push({ line: row.line, status: "error", message, data: v }); };

    const name = v.rack ?? "";
    const site = v.site ? v.site : null;
    const room = v.room ? v.room : null;
    if (!name) { fail("rack is required"); continue; }
    if (name.length > 255 || (site?.length ?? 0) > 255 || (room?.length ?? 0) > 255) { fail("rack, site and room must be at most 255 characters"); continue; }

    const kind = (v.kind || "device").toLowerCase() as UnitKind;
    if (!UNIT_KINDS.includes(kind)) { fail(`kind must be one of ${UNIT_KINDS.join(", ")}`); continue; }
    const face = (v.face || "front").toLowerCase() as RackFace;
    if (!FACES.includes(face)) { fail(`face must be one of ${FACES.join(", ")}`); continue; }
    const slot = (v.slot || "full").toLowerCase() as UnitSlot;
    if (!SLOTS.includes(slot)) { fail(`slot must be one of ${SLOTS.join(", ")}`); continue; }
    const startUnit = wholeNumber(v.start_unit ?? "");
    if (startUnit === null || startUnit < 1) { fail("start_unit must be a whole number of at least 1"); continue; }
    const heightUnits = v.height_units ? wholeNumber(v.height_units) : 1;
    if (heightUnits === null || heightUnits < 1 || heightUnits > 100) { fail("height_units must be a whole number between 1 and 100"); continue; }
    const label = v.label ? v.label : null;
    if ((label?.length ?? 0) > 255) { fail("label must be at most 255 characters"); continue; }

    let ports: number | null = null;
    if (v.ports) {
      if (kind !== "patch_panel") { fail("ports is only allowed for patch_panel rows"); continue; }
      ports = wholeNumber(v.ports);
      if (ports === null || ports < 1 || ports > 96) { fail("ports must be a whole number between 1 and 96"); continue; }
    }
    if (kind === "device") {
      if (!v.device) { fail("device is required for device rows"); continue; }
    } else {
      if (v.device) { fail("device is only allowed for device rows"); continue; }
      if (!label) { fail("label is required for non-device rows"); continue; }
    }

    const key = rackKey(site, room, name);
    let state = states.get(key);
    let spec: RackSpec | null = null;
    if (!state) {
      const matches = existing.get(key) ?? [];
      if (matches.length > 1) { fail(`Several racks match "${rackLabel(site, room, name)}"`); continue; }
      if (matches.length === 1) {
        state = { id: matches[0].id, totalUnits: matches[0].totalUnits, spans: spansByRack.get(matches[0].id) ?? [] };
      } else {
        const totalUnits = v.total_units ? wholeNumber(v.total_units) : 42;
        if (totalUnits === null || totalUnits < 1 || totalUnits > 100) { fail("total_units must be a whole number between 1 and 100"); continue; }
        state = { id: null, totalUnits, spans: [] };
        spec = { key, name, site, room, totalUnits };
      }
    }

    const span: UnitSpan = { startUnit, heightUnits, face, slot };
    if (!fitsInRack(span, state.totalUnits)) { fail(`Placement exceeds the rack height of ${state.totalUnits}U`); continue; }

    let deviceId: string | null = null;
    if (kind === "device") {
      const resolved = resolveDevice(v.device);
      if (resolved.error !== undefined) { fail(resolved.error); continue; }
      deviceId = resolved.device.id;
      const where = placed.get(deviceId);
      if (where) { fail(where === "a rack" ? "Device is already placed in a rack" : `Device is already placed by ${where}`); continue; }
    }

    const conflict = findUnitConflict(state.spans, span);
    if (conflict) {
      const by = conflict.id?.startsWith("line:") ? ` by line ${conflict.id.slice(5)}` : "";
      fail(occupiedMessage(conflict, by));
      continue;
    }

    if (spec) { states.set(key, state); racksToCreate.push(spec); newRacks.push(rackLabel(site, room, name)); }
    else if (!states.has(key)) states.set(key, state);
    state.spans.push({ ...span, id: `line:${row.line}` });
    if (deviceId) placed.set(deviceId, `line ${row.line}`);
    plan.push({
      line: row.line, status: "create", data: v,
      action: { rackKey: key, rackId: state.id, kind, deviceId, label, startUnit, heightUnits, face, slot, ports },
    });
  }
  return { rows: plan, newRacks, racksToCreate };
}

// ─── Cable planning ──────────────────────────────────

export interface PortSnapshot {
  id: string;
  deviceId: string | null;
  rackUnitId: string | null;
  name: string;
}

export interface PanelSnapshot {
  id: string;
  label: string | null;
}

export interface CableSnapshotRow {
  id: string;
  portAId: string;
  portBId: string;
  status: string;
}

export interface CableSnapshot {
  devices: DeviceSnapshot[];
  panels: PanelSnapshot[];
  ports: PortSnapshot[];
  cables: CableSnapshotRow[];
}

export interface CableEndpoint {
  key: string;
  portId: string | null;
  newPort: { deviceId: string; name: string } | null;
}

export interface CableAction {
  a: CableEndpoint;
  b: CableEndpoint;
  cableType: string | null;
  color: string | null;
  labelId: string | null;
  lengthMeters: number | null;
  promoteCableId: string | null;
}

export interface CablePlan {
  rows: PlanRow<CableAction>[];
}

type EndpointResult = { endpoint: CableEndpoint; error?: undefined } | { endpoint?: undefined; error: string };

export function planCables(rows: CsvRow[], snapshot: CableSnapshot): CablePlan {
  const resolveDevice = createDeviceResolver(snapshot.devices);
  const portByDevice = new Map<string, PortSnapshot>();
  const portByUnit = new Map<string, PortSnapshot>();
  for (const port of snapshot.ports) {
    if (port.deviceId) portByDevice.set(JSON.stringify([port.deviceId, port.name]), port);
    if (port.rackUnitId) portByUnit.set(JSON.stringify([port.rackUnitId, port.name]), port);
  }
  const panelsByLabel = new Map<string, PanelSnapshot[]>();
  for (const panel of snapshot.panels) {
    if (panel.label) panelsByLabel.set(panel.label, [...(panelsByLabel.get(panel.label) ?? []), panel]);
  }
  const busy = new Set<string>();
  const confirmedPairs = new Set<string>();
  const suggestedByPair = new Map<string, string>();
  const pairKey = (x: string, y: string) => (x < y ? `${x}|${y}` : `${y}|${x}`);
  for (const cable of snapshot.cables) {
    if (cable.status === "confirmed") {
      busy.add(`id:${cable.portAId}`);
      busy.add(`id:${cable.portBId}`);
      confirmedPairs.add(pairKey(cable.portAId, cable.portBId));
    } else if (cable.status === "suggested") suggestedByPair.set(pairKey(cable.portAId, cable.portBId), cable.id);
  }
  const usedInFile = new Map<string, number>();

  const resolveEndpoint = (token: string, portName: string): EndpointResult => {
    if (portName.length > 255) return { error: "Port names must be at most 255 characters" };
    if (/^panel:/i.test(token)) {
      const label = token.slice(6).trim();
      if (!label) return { error: "A patch panel endpoint needs a label after panel:" };
      const matches = panelsByLabel.get(label) ?? [];
      if (matches.length === 0) return { error: `Patch panel "${label}" was not found` };
      if (matches.length > 1) return { error: `Several patch panels are labeled "${label}"` };
      const port = portByUnit.get(JSON.stringify([matches[0].id, portName]));
      if (!port) return { error: `Port "${portName}" does not exist on patch panel "${label}"` };
      return { endpoint: { key: `id:${port.id}`, portId: port.id, newPort: null } };
    }
    const resolved = resolveDevice(token);
    if (resolved.error !== undefined) return { error: resolved.error };
    const port = portByDevice.get(JSON.stringify([resolved.device.id, portName]));
    if (port) return { endpoint: { key: `id:${port.id}`, portId: port.id, newPort: null } };
    return { endpoint: { key: `new:${JSON.stringify([resolved.device.id, portName])}`, portId: null, newPort: { deviceId: resolved.device.id, name: portName } } };
  };

  const plan: PlanRow<CableAction>[] = [];
  for (const row of rows) {
    const v = row.values;
    const fail = (message: string) => { plan.push({ line: row.line, status: "error", message, data: v }); };

    for (const column of CABLE_REQUIRED) {
      if (!v[column]) { fail(`${column} is required`); break; }
    }
    if (CABLE_REQUIRED.some(column => !v[column])) continue;

    const cableType = v.cable_type ? v.cable_type : null;
    const color = v.color ? v.color : null;
    const labelId = v.label_id ? v.label_id : null;
    if ((cableType?.length ?? 0) > 30 || (color?.length ?? 0) > 30) { fail("cable_type and color must be at most 30 characters"); continue; }
    if ((labelId?.length ?? 0) > 100) { fail("label_id must be at most 100 characters"); continue; }
    let lengthMeters: number | null = null;
    if (v.length_m) {
      lengthMeters = /^\d+(\.\d+)?$/.test(v.length_m) ? Number(v.length_m) : null;
      if (lengthMeters === null || lengthMeters <= 0 || lengthMeters > 10000) { fail("length_m must be a number greater than 0 and at most 10000"); continue; }
    }

    const a = resolveEndpoint(v.a_device, v.a_port);
    if (a.error !== undefined) { fail(`End A: ${a.error}`); continue; }
    const b = resolveEndpoint(v.b_device, v.b_port);
    if (b.error !== undefined) { fail(`End B: ${b.error}`); continue; }
    if (a.endpoint.key === b.endpoint.key) { fail("A cable needs two different ports"); continue; }

    const aId = a.endpoint.portId;
    const bId = b.endpoint.portId;
    if (aId && bId && confirmedPairs.has(pairKey(aId, bId))) {
      plan.push({ line: row.line, status: "skip", message: "An identical cable already exists", data: v });
      continue;
    }
    const sides: [string, CableEndpoint][] = [["A", a.endpoint], ["B", b.endpoint]];
    const clash = sides.find(([, endpoint]) => busy.has(endpoint.key) || usedInFile.has(endpoint.key));
    if (clash) {
      const earlier = usedInFile.get(clash[1].key);
      fail(`End ${clash[0]}: port is already connected by ${earlier ? `line ${earlier}` : "another cable"}`);
      continue;
    }

    usedInFile.set(a.endpoint.key, row.line);
    usedInFile.set(b.endpoint.key, row.line);
    const promoteCableId = aId && bId ? suggestedByPair.get(pairKey(aId, bId)) ?? null : null;
    plan.push({
      line: row.line, status: "create", data: v,
      message: promoteCableId ? "Promotes a suggested cable" : undefined,
      action: { a: a.endpoint, b: b.endpoint, cableType, color, labelId, lengthMeters, promoteCableId },
    });
  }
  return { rows: plan };
}

// ─── Preview payload ─────────────────────────────────

export interface PreviewResponse {
  kind: ImportKind;
  summary: { total: number; create: number; skip: number; error: number };
  rows: { line: number; status: RowStatus; message?: string; data: Record<string, string> }[];
  newRacks: string[];
}

export function buildPreview(kind: ImportKind, rows: PlanRow<unknown>[], newRacks: string[] = []): PreviewResponse {
  const count = (status: RowStatus) => rows.filter(row => row.status === status).length;
  return {
    kind,
    summary: { total: rows.length, create: count("create"), skip: count("skip"), error: count("error") },
    rows: rows.map(({ line, status, message, data }) => ({ line, status, ...(message ? { message } : {}), data })),
    newRacks,
  };
}
