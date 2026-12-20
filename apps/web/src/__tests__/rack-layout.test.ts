import { describe, expect, it } from "vitest";
import { faceCoverage, rackLocationText, rackRowIndex, unitLabelRange, unitsForFace } from "../lib/rack-layout";

describe("Rack layout", () => {
  it("places U1 at the bottom for ascending racks", () => {
    expect(rackRowIndex(1, 1, 42, false)).toBe(41);
    expect(rackRowIndex(40, 3, 42, false)).toBe(0);
  });

  it("places U1 at the top for descending racks", () => {
    expect(rackRowIndex(1, 1, 42, true)).toBe(0);
    expect(rackRowIndex(10, 2, 42, true)).toBe(9);
  });

  it("includes units that span both faces on either side", () => {
    const units = [{ face: "front" as const }, { face: "rear" as const }, { face: "both" as const }];
    expect(unitsForFace(units, "front")).toHaveLength(2);
    expect(unitsForFace(units, "rear")).toHaveLength(2);
  });

  it("reports which halves of each unit are covered on the requested face", () => {
    const units = [
      { startUnit: 2, heightUnits: 2, face: "front" as const, slot: "full" as const },
      { startUnit: 4, heightUnits: 1, face: "rear" as const, slot: "full" as const },
      { startUnit: 5, heightUnits: 1, face: "rear" as const, slot: "left" as const },
    ];
    const front = faceCoverage(units, "front", 6);
    expect(front.get(1)).toEqual({ left: false, right: false });
    expect(front.get(2)).toEqual({ left: true, right: true });
    expect(front.get(3)).toEqual({ left: true, right: true });
    expect(front.get(6)).toEqual({ left: false, right: false });
    const rear = faceCoverage(units, "rear", 6);
    expect(rear.get(4)).toEqual({ left: true, right: true });
    expect(rear.get(5)).toEqual({ left: true, right: false });
    // Units on the other face do not cover anything here.
    expect(rear.get(2)).toEqual({ left: false, right: false });
  });

  it("treats legacy placements without a slot value as full width", () => {
    const units = [{ startUnit: 3, heightUnits: 1, face: "front" as const, slot: undefined as unknown as string }];
    const coverage = faceCoverage(units, "front", 3);
    expect(coverage.get(3)).toEqual({ left: true, right: true });
    expect(coverage.get(1)).toEqual({ left: false, right: false });
  });

  it("formats unit ranges and locations", () => {
    expect(unitLabelRange(7, 1)).toBe("U7");
    expect(unitLabelRange(7, 2)).toBe("U7–U8");
    expect(rackLocationText({ site: "DC1", room: null, rackName: "A3", startUnit: 20, heightUnits: 2 })).toBe("DC1 · A3 · U20–U21");
  });
});
