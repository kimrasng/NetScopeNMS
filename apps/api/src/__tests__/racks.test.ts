import { describe, it, expect } from "vitest";
import { rackSchema, unitSchema, unitUpdateSchema } from "../routes/racks.js";
import { findUnitConflict, fitsInRack, generatePatchPanelPorts, isUniqueViolation, occupiedMessage, traceCablePath, unitsOverlap, type UnitSpan } from "../services/racks.js";

const span = (startUnit: number, heightUnits: number, face: UnitSpan["face"] = "front", id?: string): UnitSpan => ({ id, startUnit, heightUnits, face });

describe("Rack unit placement", () => {
  it("detects overlapping unit ranges on the same face", () => {
    expect(unitsOverlap(span(10, 2), span(11, 1))).toBe(true);
    expect(unitsOverlap(span(10, 2), span(12, 1))).toBe(false);
    expect(unitsOverlap(span(10, 4), span(11, 1))).toBe(true);
  });

  it("treats front and rear as independent unless a unit spans both", () => {
    expect(unitsOverlap(span(10, 2, "front"), span(10, 2, "rear"))).toBe(false);
    expect(unitsOverlap(span(10, 2, "both"), span(10, 1, "rear"))).toBe(true);
    expect(unitsOverlap(span(10, 2, "front"), span(11, 1, "both"))).toBe(true);
  });

  it("keeps full width covering both halves", () => {
    const base = { startUnit: 10, heightUnits: 1, face: "front" as const };
    expect(unitsOverlap({ ...base, slot: "full" }, { ...base, slot: "left" })).toBe(true);
    expect(unitsOverlap({ ...base, slot: "full" }, { ...base, slot: "right" })).toBe(true);
    expect(unitsOverlap({ ...base, slot: "left" }, { ...base, slot: "full" })).toBe(true);
    expect(unitsOverlap({ ...base, slot: "left" }, { ...base, slot: "right" })).toBe(false);
    expect(unitsOverlap({ ...base, slot: "left" }, { ...base, slot: "left" })).toBe(true);
    expect(unitsOverlap({ ...base, slot: "right" }, { ...base, slot: "right" })).toBe(true);
  });

  it("combines face and slot intersection", () => {
    const base = { startUnit: 10, heightUnits: 1 };
    expect(unitsOverlap({ ...base, face: "front", slot: "left" }, { ...base, face: "rear", slot: "left" })).toBe(false);
    expect(unitsOverlap({ ...base, face: "front", slot: "left" }, { ...base, face: "rear", slot: "right" })).toBe(false);
    expect(unitsOverlap({ ...base, face: "both", slot: "left" }, { ...base, face: "front", slot: "right" })).toBe(false);
    expect(unitsOverlap({ ...base, face: "both", slot: "left" }, { ...base, face: "front", slot: "left" })).toBe(true);
    expect(unitsOverlap({ ...base, face: "front", slot: "full" }, { ...base, face: "both", slot: "right" })).toBe(true);
  });

  it("treats omitted slot values as full width", () => {
    const base = { startUnit: 10, heightUnits: 1, face: "front" as const };
    expect(unitsOverlap({ ...base }, { ...base, slot: "left" })).toBe(true);
    expect(unitsOverlap({ ...base, slot: "right" }, { ...base })).toBe(true);
  });

  it("keeps half-width units free for the other face", () => {
    expect(unitsOverlap(span(10, 1, "front", undefined), { startUnit: 10, heightUnits: 1, face: "front", slot: "left" })).toBe(true);
  });

  it("finds conflicts across multi-unit spans of half width", () => {
    const existing = [{ id: "a", startUnit: 10, heightUnits: 2, face: "front" as const, slot: "right" as const }];
    expect(findUnitConflict(existing, { startUnit: 11, heightUnits: 1, face: "front", slot: "right" })?.id).toBe("a");
    expect(findUnitConflict(existing, { startUnit: 11, heightUnits: 1, face: "front", slot: "left" })).toBeUndefined();
    expect(findUnitConflict(existing, { startUnit: 9, heightUnits: 3, face: "front", slot: "left" })).toBeUndefined();
    expect(findUnitConflict(existing, { startUnit: 9, heightUnits: 3, face: "front", slot: "full" })?.id).toBe("a");
  });

  it("ignores the unit being moved when looking for conflicts", () => {
    const existing = [span(10, 2, "front", "a"), span(20, 1, "front", "b")];
    expect(findUnitConflict(existing, span(10, 3, "front", "a"))).toBeUndefined();
    expect(findUnitConflict(existing, span(19, 2, "front", "c"))?.id).toBe("b");
  });

  it("keeps placements inside the rack height", () => {
    expect(fitsInRack(span(1, 42), 42)).toBe(true);
    expect(fitsInRack(span(42, 2), 42)).toBe(false);
    expect(fitsInRack(span(0, 1), 42)).toBe(false);
  });
});

describe("Cable path tracing", () => {
  const ports = [
    { id: "server-eth0", pairedPortId: null },
    { id: "panel-1F", pairedPortId: "panel-1R" },
    { id: "panel-1R", pairedPortId: "panel-1F" },
    { id: "switch-g1", pairedPortId: null },
    { id: "lonely", pairedPortId: null },
  ];

  it("completes a directly connected path in either direction", () => {
    const a = "server-eth0";
    const b = "switch-g1";
    const cables = [{ id: "direct", portAId: a, portBId: b }];
    for (const [start, end] of [[a, b], [b, a]]) {
      expect(traceCablePath(start, ports, cables)).toEqual({
        complete: true,
        endPortId: end,
        hops: [
          { portId: start, cableId: null, via: "start" },
          { portId: end, cableId: "direct", via: "cable" },
        ],
      });
    }
  });

  it("follows cables through a patch panel to the far device", () => {
    const cables = [
      { id: "c1", portAId: "server-eth0", portBId: "panel-1F" },
      { id: "c2", portAId: "switch-g1", portBId: "panel-1R" },
    ];
    const result = traceCablePath("server-eth0", ports, cables);
    expect(result.complete).toBe(true);
    expect(result.endPortId).toBe("switch-g1");
    expect(result.hops.map(hop => hop.portId)).toEqual(["server-eth0", "panel-1F", "panel-1R", "switch-g1"]);
    expect(result.hops.map(hop => hop.via)).toEqual(["start", "cable", "patch_panel", "cable"]);
  });

  it("reports an incomplete path when the patch panel's far side is unplugged", () => {
    const result = traceCablePath("server-eth0", ports, [{ id: "c1", portAId: "server-eth0", portBId: "panel-1F" }]);
    expect(result.complete).toBe(false);
    expect(result.endPortId).toBe("panel-1R");
  });

  it("returns only the start hop for an unconnected port", () => {
    const result = traceCablePath("lonely", ports, []);
    expect(result.complete).toBe(false);
    expect(result.hops).toHaveLength(1);
  });

  it("stops on cycles instead of looping forever", () => {
    const loopPorts = [{ id: "a", pairedPortId: "b" }, { id: "b", pairedPortId: "a" }];
    const result = traceCablePath("a", loopPorts, [{ id: "c1", portAId: "a", portBId: "b" }]);
    expect(result.complete).toBe(false);
  });
});

describe("Patch panel port generation", () => {
  it("creates paired front and rear ports", () => {
    const ports = generatePatchPanelPorts(2);
    expect(ports.map(port => port.name)).toEqual(["1F", "1R", "2F", "2R"]);
    for (const port of ports) {
      const pair = ports.find(candidate => candidate.key === port.pairKey);
      expect(pair?.pairKey).toBe(port.key);
      expect(pair?.side).not.toBe(port.side);
    }
  });
});

describe("Unique violation detection", () => {
  const violation = { code: "23505", constraint_name: "racks_site_room_name_unique" };

  it("matches a postgres error by code and constraint", () => {
    expect(isUniqueViolation(violation, "racks_site_room_name_unique")).toBe(true);
  });

  it("matches an error wrapped in a cause chain", () => {
    expect(isUniqueViolation(new Error("Failed query", { cause: violation }), "racks_site_room_name_unique")).toBe(true);
  });

  it("ignores other constraints, codes, and non-objects", () => {
    expect(isUniqueViolation(violation, "other_unique")).toBe(false);
    expect(isUniqueViolation({ ...violation, code: "23503" }, "racks_site_room_name_unique")).toBe(false);
    expect(isUniqueViolation(null, "racks_site_room_name_unique")).toBe(false);
    expect(isUniqueViolation("23505", "racks_site_room_name_unique")).toBe(false);
  });
});

describe("Occupied message", () => {
  it("uses singular wording for a single unit", () => {
    expect(occupiedMessage(span(3, 1))).toBe("Unit 3 is already occupied");
    expect(occupiedMessage(span(5, 2))).toBe("Units 5-6 are already occupied");
    expect(occupiedMessage(span(1, 2), " by line 2")).toBe("Units 1-2 are already occupied by line 2");
  });
});

describe("Rack schema normalization", () => {
  it("turns empty or blank site and room into null and trims text", () => {
    expect(rackSchema.parse({ name: "  R-A ", site: "", room: "   " })).toMatchObject({ name: "R-A", site: null, room: null });
    expect(rackSchema.parse({ name: "R-A", site: " DC1 ", room: null })).toMatchObject({ site: "DC1", room: null });
    expect(rackSchema.parse({ name: "R-A" }).site).toBeUndefined();
  });

  it("normalizes partial updates and rejects blank names", () => {
    expect(rackSchema.partial().parse({ site: "" })).toEqual({ site: null });
    expect(rackSchema.partial().parse({ room: " Room 1 " })).toEqual({ room: "Room 1" });
    expect(rackSchema.safeParse({ name: "   " }).success).toBe(false);
    expect(rackSchema.partial().safeParse({ name: " " }).success).toBe(false);
  });
});

describe("Rack unit schema", () => {
  it("defaults to a full placement and accepts explicit slots", () => {
    expect(unitSchema.parse({ kind: "device", deviceId: "f5b1e1e0-0000-4000-8000-000000000001", startUnit: 3 }).slot).toBe("full");
    expect(unitSchema.parse({ kind: "device", deviceId: "f5b1e1e0-0000-4000-8000-000000000001", startUnit: 3, slot: "left", face: "rear" })).toMatchObject({ slot: "left", face: "rear" });
    expect(unitSchema.safeParse({ kind: "device", deviceId: "f5b1e1e0-0000-4000-8000-000000000001", startUnit: 3, slot: "middle" }).success).toBe(false);
  });

  it("accepts the reserved kind like other non-device kinds", () => {
    const parsed = unitSchema.parse({ kind: "reserved", label: "Reserved space", startUnit: 2 });
    expect(parsed.kind).toBe("reserved");
    expect(parsed.slot).toBe("full");
    expect(parsed.deviceId).toBeUndefined();
    expect(unitSchema.safeParse({ kind: "reserved", label: "Reserved space", startUnit: 2, deviceId: "f5b1e1e0-0000-4000-8000-000000000001" }).success).toBe(false);
    expect(unitSchema.safeParse({ kind: "reserved", startUnit: 2 }).success).toBe(false);
  });

  it("keeps slot optional on unit updates", () => {
    expect(unitUpdateSchema.safeParse({ startUnit: 4 }).success).toBe(true);
    expect(unitUpdateSchema.safeParse({ slot: "right" }).success).toBe(true);
    expect(unitUpdateSchema.safeParse({ slot: "wide" }).success).toBe(false);
  });
});
