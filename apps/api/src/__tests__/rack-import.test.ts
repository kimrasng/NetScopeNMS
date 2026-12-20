import { describe, expect, it } from "vitest";
import {
  buildPreview, parseCsv, parseCsvTable, parseImportCsv, planCables, planPlacements,
  type CableSnapshot, type CsvRow, type PlacementSnapshot,
} from "../services/rack-import.js";

const rows = (...items: Record<string, string>[]): CsvRow[] => items.map((values, index) => ({ line: index + 2, values }));

const baseSnapshot = (): PlacementSnapshot => ({
  racks: [{ id: "r1", name: "A1", site: "HQ", room: "DC1", totalUnits: 10 }],
  units: [{ id: "u1", rackId: "r1", deviceId: "d-placed", startUnit: 5, heightUnits: 2, face: "front", slot: "full" }],
  devices: [
    { id: "d1", name: "sw-1", ip: "10.0.0.1" },
    { id: "d2", name: "sw-2", ip: "10.0.0.2" },
    { id: "d-placed", name: "core", ip: "10.0.0.9" },
    { id: "d3", name: "dup", ip: "10.0.0.3" },
    { id: "d4", name: "dup", ip: "10.0.0.4" },
  ],
});

describe("parseCsv", () => {
  it("handles quotes, escaped quotes, commas and newlines inside quotes", () => {
    const result = parseCsv("a,b\n\"x,1\",\"he said \"\"hi\"\"\"\n\"multi\nline\",z\n");
    expect(result.records?.map(record => record.fields)).toEqual([["a", "b"], ["x,1", "he said \"hi\""], ["multi\nline", "z"]]);
    expect(result.records?.map(record => record.line)).toEqual([1, 2, 3]);
  });

  it("handles CRLF, BOM and trailing blank lines", () => {
    const result = parseCsv("\uFEFFa,b\r\n1,2\r\n\r\n\r\n");
    expect(result.records?.map(record => record.fields)).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("reports an unterminated quote", () => {
    expect(parseCsv("a\n\"oops").error).toMatch(/line 2/);
  });

  it("keeps a final record without trailing newline", () => {
    expect(parseCsv("a,b\n1,").records?.[1].fields).toEqual(["1", ""]);
  });
});

describe("parseCsvTable", () => {
  it("matches headers case-insensitively, trims, and ignores unknown columns", () => {
    const result = parseCsvTable(" Rack , Start Unit ,junk\n A1 ,3,x\n", ["rack", "start_unit"], ["rack", "start_unit"]);
    expect(result.rows).toEqual([{ line: 2, values: { rack: "A1", start_unit: "3" } }]);
  });

  it("returns a single clear error for missing required columns", () => {
    const result = parseCsvTable("rack\nA1\n", ["rack", "start_unit"], ["rack", "start_unit"]);
    expect(result.error).toBe("Missing required column: start_unit");
  });

  it("rejects empty input, header-only input and too many rows", () => {
    expect(parseCsvTable("", ["a"], ["a"]).error).toBe("The CSV is empty");
    expect(parseCsvTable("a\n", ["a"], ["a"]).error).toBe("The CSV has no data rows");
    expect(parseCsvTable("a\n1\n2\n3\n", ["a"], ["a"], 2).error).toMatch(/Too many rows/);
  });

  it("skips fully blank rows but keeps line numbers", () => {
    const result = parseCsvTable("a,b\n,\n1,2\n", ["a"], ["a", "b"]);
    expect(result.rows?.map(row => row.line)).toEqual([3]);
  });

  it("selects the column set by import kind", () => {
    expect(parseImportCsv("cables", "a_device,a_port\n").error).toMatch(/b_device, b_port/);
  });

  it("recognizes the optional slot column for placements", () => {
    expect(parseImportCsv("placements", "rack,start_unit,slot\nA1,1,left\n").rows).toEqual([{ line: 2, values: { rack: "A1", start_unit: "1", slot: "left" } }]);
    expect(parseImportCsv("placements", "rack,start_unit\nA1,1\n").rows).toEqual([{ line: 2, values: { rack: "A1", start_unit: "1" } }]);
  });
});

describe("planPlacements", () => {
  it("creates a placement in an existing rack matched by site, room and name", () => {
    const plan = planPlacements(rows({ rack: "A1", site: "HQ", room: "DC1", start_unit: "1", device: "sw-1" }), baseSnapshot());
    expect(plan.rows[0].status).toBe("create");
    expect(plan.rows[0].action).toMatchObject({ rackId: "r1", deviceId: "d1", kind: "device", face: "front", heightUnits: 1 });
    expect(plan.newRacks).toEqual([]);
  });

  it("auto-creates missing racks with total_units from the first row and default 42", () => {
    const plan = planPlacements(rows(
      { rack: "B1", total_units: "12", start_unit: "1", kind: "pdu", label: "PDU" },
      { rack: "B1", total_units: "50", start_unit: "2", kind: "pdu", label: "PDU2" },
      { rack: "C1", start_unit: "42", kind: "blank", label: "x" },
    ), baseSnapshot());
    expect(plan.racksToCreate.map(rack => rack.totalUnits)).toEqual([12, 42]);
    expect(plan.newRacks).toEqual(["B1", "C1"]);
    expect(plan.rows.map(row => row.status)).toEqual(["create", "create", "create"]);
  });

  it("ignores total_units for an existing rack and treats empty site as null", () => {
    const snapshot = baseSnapshot();
    snapshot.racks.push({ id: "r2", name: "Z", site: null, room: null, totalUnits: 4 });
    const plan = planPlacements(rows({ rack: "Z", total_units: "999", start_unit: "4", kind: "other", label: "x" }), snapshot);
    expect(plan.rows[0].status).toBe("create");
    expect(plan.racksToCreate).toEqual([]);
  });

  it("validates total_units for new racks", () => {
    const plan = planPlacements(rows({ rack: "N", total_units: "101", start_unit: "1", kind: "other", label: "x" }), baseSnapshot());
    expect(plan.rows[0].message).toMatch(/total_units/);
    expect(plan.racksToCreate).toEqual([]);
  });

  it("rejects placements that exceed the rack height", () => {
    const plan = planPlacements(rows({ rack: "A1", site: "HQ", room: "DC1", start_unit: "9", height_units: "3", device: "sw-1" }), baseSnapshot());
    expect(plan.rows[0]).toMatchObject({ status: "error", message: "Placement exceeds the rack height of 10U" });
  });

  it("detects overlap against units already in the database", () => {
    const plan = planPlacements(rows({ rack: "A1", site: "HQ", room: "DC1", start_unit: "6", device: "sw-1" }), baseSnapshot());
    expect(plan.rows[0]).toMatchObject({ status: "error", message: "Units 5-6 are already occupied" });
  });

  it("detects overlap with earlier rows in the file and honours face rules", () => {
    const base = { rack: "A1", site: "HQ", room: "DC1" };
    const plan = planPlacements(rows(
      { ...base, start_unit: "1", height_units: "2", face: "front", device: "sw-1" },
      { ...base, start_unit: "2", face: "front", device: "sw-2" },
      { ...base, start_unit: "2", face: "rear", kind: "pdu", label: "rear pdu" },
      { ...base, start_unit: "1", face: "both", kind: "other", label: "wide" },
    ), baseSnapshot());
    expect(plan.rows.map(row => row.status)).toEqual(["create", "error", "create", "error"]);
    expect(plan.rows[1].message).toBe("Units 1-2 are already occupied by line 2");
  });

  it("uses singular wording when a single unit conflicts", () => {
    const base = { rack: "A1", site: "HQ", room: "DC1" };
    const plan = planPlacements(rows(
      { ...base, start_unit: "3", device: "sw-1" },
      { ...base, start_unit: "3", kind: "pdu", label: "pdu" },
    ), baseSnapshot());
    expect(plan.rows[1].message).toBe("Unit 3 is already occupied by line 2");
  });

  it("defaults an omitted slot column to full and accepts explicit halves", () => {
    const base = { rack: "A1", site: "HQ", room: "DC1", face: "front" };
    const plan = planPlacements(rows(
      { ...base, start_unit: "1", device: "sw-1" },
      { ...base, start_unit: "2", device: "sw-2", slot: "Left" },
    ), baseSnapshot());
    expect(plan.rows.map(row => row.status)).toEqual(["create", "create"]);
    expect(plan.rows[0].action?.slot).toBe("full");
    expect(plan.rows[1].action?.slot).toBe("left");
  });

  it("lets left and right coexist on the same unit and face", () => {
    const base = { rack: "A1", site: "HQ", room: "DC1", face: "front", start_unit: "4", kind: "pdu" };
    const plan = planPlacements(rows(
      { ...base, label: "left pdu", slot: "left" },
      { ...base, label: "right pdu", slot: "right" },
    ), baseSnapshot());
    expect(plan.rows.map(row => row.status)).toEqual(["create", "create"]);
  });

  it("rejects overlapping halves and honors database slots", () => {
    const base = { rack: "A1", site: "HQ", room: "DC1", face: "front" };
    const plan = planPlacements(rows(
      { ...base, start_unit: "7", kind: "pdu", label: "a", slot: "left" },
      { ...base, start_unit: "7", kind: "pdu", label: "b", slot: "full" },
      { ...base, start_unit: "7", kind: "pdu", label: "c", slot: "right" },
      { ...base, start_unit: "7", kind: "pdu", label: "d", slot: "right" },
    ), baseSnapshot());
    expect(plan.rows.map(row => row.status)).toEqual(["create", "error", "create", "error"]);
    expect(plan.rows.map(row => row.message)).toEqual([undefined, "Unit 7 is already occupied by line 2", undefined, "Unit 7 is already occupied by line 4"]);
  });

  it("rejects an unknown slot value", () => {
    const plan = planPlacements(rows({ rack: "A1", site: "HQ", room: "DC1", start_unit: "1", device: "sw-1", slot: "wide" }), baseSnapshot());
    expect(plan.rows[0]).toMatchObject({ status: "error", message: "slot must be one of full, left, right" });
  });

  it("does not let error rows occupy space", () => {
    const base = { rack: "A1", site: "HQ", room: "DC1" };
    const plan = planPlacements(rows(
      { ...base, start_unit: "1", device: "missing" },
      { ...base, start_unit: "1", device: "sw-1" },
    ), baseSnapshot());
    expect(plan.rows.map(row => row.status)).toEqual(["error", "create"]);
  });

  it("rejects a device placed twice, in the database or in the file", () => {
    const base = { rack: "A1", site: "HQ", room: "DC1" };
    const plan = planPlacements(rows(
      { ...base, start_unit: "1", device: "core" },
      { ...base, start_unit: "1", device: "sw-1" },
      { ...base, start_unit: "3", device: "10.0.0.1" },
    ), baseSnapshot());
    expect(plan.rows[0].message).toBe("Device is already placed in a rack");
    expect(plan.rows[1].status).toBe("create");
    expect(plan.rows[2].message).toBe("Device is already placed by line 3");
  });

  it("resolves devices by name then IP and reports unknown or ambiguous devices", () => {
    const base = { rack: "A1", site: "HQ", room: "DC1" };
    const plan = planPlacements(rows(
      { ...base, start_unit: "1", device: "10.0.0.2" },
      { ...base, start_unit: "2", device: "ghost" },
      { ...base, start_unit: "3", device: "dup" },
    ), baseSnapshot());
    expect(plan.rows[0].action?.deviceId).toBe("d2");
    expect(plan.rows[1].message).toMatch(/not found/);
    expect(plan.rows[2].message).toMatch(/Several devices match name "dup"/);
  });

  it("enforces kind-specific columns", () => {
    const base = { rack: "A1", site: "HQ", room: "DC1", start_unit: "1" };
    const plan = planPlacements(rows(
      { ...base, kind: "pdu" },
      { ...base, kind: "pdu", label: "p", device: "sw-1" },
      { ...base, kind: "bogus", label: "p" },
      { ...base, face: "side", device: "sw-1" },
      { ...base, device: "sw-1", ports: "4" },
      { ...base, start_unit: "0", device: "sw-1" },
    ), baseSnapshot());
    expect(plan.rows.map(row => row.status)).toEqual(Array(6).fill("error"));
    expect(plan.rows[0].message).toBe("label is required for non-device rows");
    expect(plan.rows[4].message).toBe("ports is only allowed for patch_panel rows");
  });

  it("accepts ports for patch panels within 1-96", () => {
    const base = { rack: "A1", site: "HQ", room: "DC1", kind: "patch_panel", label: "PP1" };
    const plan = planPlacements(rows({ ...base, start_unit: "1", ports: "24" }, { ...base, start_unit: "2", ports: "97" }), baseSnapshot());
    expect(plan.rows[0].action?.ports).toBe(24);
    expect(plan.rows[1].status).toBe("error");
  });

  it("builds a preview summary", () => {
    const plan = planPlacements(rows({ rack: "A1", site: "HQ", room: "DC1", start_unit: "1", device: "sw-1" }, { rack: "", start_unit: "1" }), baseSnapshot());
    const preview = buildPreview("placements", plan.rows, plan.newRacks);
    expect(preview.summary).toEqual({ total: 2, create: 1, skip: 0, error: 1 });
    expect(preview.rows[0]).not.toHaveProperty("action");
  });
});

const cableSnapshot = (): CableSnapshot => ({
  devices: [
    { id: "d1", name: "sw-1", ip: "10.0.0.1" },
    { id: "d2", name: "sw-2", ip: "10.0.0.2" },
  ],
  panels: [{ id: "pp1", label: "PP1" }, { id: "pp2", label: "DUP" }, { id: "pp3", label: "DUP" }],
  ports: [
    { id: "p1", deviceId: "d1", rackUnitId: null, name: "Gi1" },
    { id: "p2", deviceId: "d2", rackUnitId: null, name: "Gi1" },
    { id: "p3", deviceId: "d2", rackUnitId: null, name: "Gi2" },
    { id: "pf1", deviceId: null, rackUnitId: "pp1", name: "1F" },
    { id: "pf2", deviceId: null, rackUnitId: "pp1", name: "2F" },
  ],
  cables: [],
});

describe("planCables", () => {
  const cable = (extra: Record<string, string> = {}) => ({ a_device: "sw-1", a_port: "Gi1", b_device: "sw-2", b_port: "Gi1", ...extra });

  it("creates a cable between existing ports with metadata", () => {
    const plan = planCables(rows(cable({ cable_type: "cat6", color: "blue", label_id: "C-1", length_m: "2.5" })), cableSnapshot());
    expect(plan.rows[0].status).toBe("create");
    expect(plan.rows[0].action).toMatchObject({ cableType: "cat6", color: "blue", labelId: "C-1", lengthMeters: 2.5, promoteCableId: null });
  });

  it("plans automatic creation of missing device ports, by IP too", () => {
    const plan = planCables(rows({ a_device: "10.0.0.1", a_port: "Gi9", b_device: "sw-2", b_port: "Gi2" }), cableSnapshot());
    expect(plan.rows[0].action?.a).toMatchObject({ portId: null, newPort: { deviceId: "d1", name: "Gi9" } });
    expect(plan.rows[0].action?.b.portId).toBe("p3");
  });

  it("parses patch panel endpoints and requires existing panel ports", () => {
    const plan = planCables(rows(
      { a_device: "sw-1", a_port: "Gi1", b_device: "panel:PP1", b_port: "1F" },
      { a_device: "sw-2", a_port: "Gi1", b_device: "panel:PP1", b_port: "99F" },
      { a_device: "sw-2", a_port: "Gi2", b_device: "panel:NOPE", b_port: "1F" },
      { a_device: "sw-2", a_port: "Gi2", b_device: "panel:DUP", b_port: "1F" },
    ), cableSnapshot());
    expect(plan.rows[0].action?.b.portId).toBe("pf1");
    expect(plan.rows[1].message).toBe("End B: Port \"99F\" does not exist on patch panel \"PP1\"");
    expect(plan.rows[2].message).toMatch(/Patch panel "NOPE" was not found/);
    expect(plan.rows[3].message).toMatch(/Several patch panels are labeled "DUP"/);
  });

  it("rejects the same port on both ends and unknown devices", () => {
    const plan = planCables(rows(
      { a_device: "sw-1", a_port: "Gi1", b_device: "10.0.0.1", b_port: "Gi1" },
      { a_device: "ghost", a_port: "1", b_device: "sw-2", b_port: "Gi1" },
    ), cableSnapshot());
    expect(plan.rows[0].message).toBe("A cable needs two different ports");
    expect(plan.rows[1].message).toMatch(/End A: Device "ghost"/);
  });

  it("rejects ports already used by a confirmed cable or an earlier row", () => {
    const snapshot = cableSnapshot();
    snapshot.cables = [{ id: "c1", portAId: "p1", portBId: "pf2", status: "confirmed" }];
    const plan = planCables(rows(
      cable(),
      { a_device: "sw-2", a_port: "Gi1", b_device: "sw-2", b_port: "Gi2" },
      { a_device: "sw-2", a_port: "Gi4", b_device: "sw-1", b_port: "Gi5" },
      { a_device: "sw-1", a_port: "Gi5", b_device: "sw-2", b_port: "Gi3" },
    ), snapshot);
    expect(plan.rows[0]).toMatchObject({ status: "error", message: "End A: port is already connected by another cable" });
    expect(plan.rows[1].status).toBe("create");
    expect(plan.rows[2].status).toBe("create");
    expect(plan.rows[3].message).toBe("End A: port is already connected by line 4");
  });

  it("reuses a new port referenced twice only once", () => {
    const plan = planCables(rows(
      { a_device: "sw-1", a_port: "New", b_device: "sw-2", b_port: "Gi1" },
      { a_device: "sw-1", a_port: "New", b_device: "sw-2", b_port: "Gi2" },
    ), cableSnapshot());
    expect(plan.rows.map(row => row.status)).toEqual(["create", "error"]);
  });

  it("skips an identical confirmed cable in either direction", () => {
    const snapshot = cableSnapshot();
    snapshot.cables = [{ id: "c1", portAId: "p2", portBId: "p1", status: "confirmed" }];
    const plan = planCables(rows(cable()), snapshot);
    expect(plan.rows[0]).toMatchObject({ status: "skip", message: "An identical cable already exists" });
    expect(buildPreview("cables", plan.rows).summary).toEqual({ total: 1, create: 0, skip: 1, error: 0 });
  });

  it("promotes a suggested cable for the same pair", () => {
    const snapshot = cableSnapshot();
    snapshot.cables = [{ id: "s1", portAId: "p2", portBId: "p1", status: "suggested" }];
    const plan = planCables(rows(cable()), snapshot);
    expect(plan.rows[0]).toMatchObject({ status: "create", message: "Promotes a suggested cable" });
    expect(plan.rows[0].action?.promoteCableId).toBe("s1");
  });

  it("validates optional cable fields", () => {
    const plan = planCables(rows(cable({ length_m: "-1" }), cable({ length_m: "abc" }), cable({ color: "x".repeat(31) }), { ...cable(), a_port: "" }), cableSnapshot());
    expect(plan.rows.map(row => row.status)).toEqual(Array(4).fill("error"));
    expect(plan.rows[3].message).toBe("a_port is required");
  });
});
