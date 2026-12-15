import { describe, expect, it } from "vitest";
import { freeUnits, rackLocationText, rackRowIndex, unitLabelRange, unitsForFace } from "../lib/rack-layout";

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

  it("lists units that are free on the requested face", () => {
    const units = [{ startUnit: 2, heightUnits: 2, face: "front" as const }, { startUnit: 4, heightUnits: 1, face: "rear" as const }];
    expect(freeUnits(units, 5, "front")).toEqual([1, 4, 5]);
    expect(freeUnits(units, 5, "rear")).toEqual([1, 2, 3, 5]);
  });

  it("formats unit ranges and locations", () => {
    expect(unitLabelRange(7, 1)).toBe("U7");
    expect(unitLabelRange(7, 2)).toBe("U7–U8");
    expect(rackLocationText({ site: "DC1", room: null, rackName: "A3", startUnit: 20, heightUnits: 2 })).toBe("DC1 · A3 · U20–U21");
  });
});
