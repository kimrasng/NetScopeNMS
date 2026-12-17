import { describe, it, expect } from "vitest";
import { findUnitConflict, fitsInRack, generatePatchPanelPorts, isUniqueViolation, traceCablePath, unitsOverlap, type UnitSpan } from "../services/racks.js";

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
