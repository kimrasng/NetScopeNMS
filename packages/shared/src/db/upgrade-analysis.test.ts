import { describe, expect, it } from "vitest";
import { analyzeUpgrade, findDuplicates, findHeightOverflows, findOverlaps, formatReport, previewMerges, summarizeMerge, type RackRow, type UnitRow } from "./upgrade-analysis.js";

const rack = (id: string, over: Partial<RackRow> = {}): RackRow => ({ id, name: "A1", site: null, room: null, totalUnits: 42, createdAt: "2026-01-01T00:00:00.000Z", ...over });
const unit = (id: string, rackId: string, startUnit: number, heightUnits: number, face = "front"): UnitRow => ({ id, rackId, deviceId: null, deviceName: null, label: id, startUnit, heightUnits, face });

describe("findDuplicates", () => {
  it("treats blank, whitespace and NULL site/room as the same value", () => {
    const groups = findDuplicates([
      rack("r1", { site: null }),
      rack("r2", { site: "" }),
      rack("r3", { site: "   ", room: " " }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.racks.map(r => r.id)).toEqual(["r1", "r2", "r3"]);
    expect(groups[0]?.site).toBeNull();
  });

  it("does not group different names, sites or rooms", () => {
    expect(findDuplicates([rack("r1"), rack("r2", { name: "A2" }), rack("r3", { site: "S" }), rack("r4", { room: "R" })])).toEqual([]);
  });

  it("orders racks oldest first", () => {
    const [group] = findDuplicates([rack("new", { createdAt: "2026-03-01T00:00:00.000Z" }), rack("old", { createdAt: "2026-01-01T00:00:00.000Z" })]);
    expect(group?.racks.map(r => r.id)).toEqual(["old", "new"]);
  });
});

describe("findOverlaps", () => {
  const racks = [rack("r1")];
  const overlapsFor = (aFace: string, bFace: string) => findOverlaps(racks, [unit("a", "r1", 5, 2, aFace), unit("b", "r1", 6, 2, bFace)]).length;

  it("applies the face matrix", () => {
    expect(overlapsFor("front", "front")).toBe(1);
    expect(overlapsFor("rear", "rear")).toBe(1);
    expect(overlapsFor("front", "rear")).toBe(0);
    expect(overlapsFor("rear", "front")).toBe(0);
    expect(overlapsFor("both", "front")).toBe(1);
    expect(overlapsFor("front", "both")).toBe(1);
    expect(overlapsFor("both", "rear")).toBe(1);
    expect(overlapsFor("both", "both")).toBe(1);
  });

  it("uses inclusive range bounds", () => {
    expect(findOverlaps(racks, [unit("a", "r1", 1, 2), unit("b", "r1", 2, 1)])).toHaveLength(1);
    expect(findOverlaps(racks, [unit("a", "r1", 1, 2), unit("b", "r1", 3, 1)])).toHaveLength(0);
  });

  it("treats missing slot values as full width, as pre-migration rows did", () => {
    expect(findOverlaps(racks, [unit("a", "r1", 5, 2), unit("b", "r1", 6, 1)])).toHaveLength(1);
    expect(findOverlaps(racks, [{ ...unit("a", "r1", 5, 2), slot: "left" }, unit("b", "r1", 6, 1)])).toHaveLength(1);
    expect(findOverlaps(racks, [{ ...unit("a", "r1", 5, 2), slot: null }, unit("b", "r1", 6, 2, "front")])).
      toHaveLength(1);
  });

  it("keeps opposite halves from conflicting", () => {
    const half = { ...unit("a", "r1", 5, 1), slot: "left" } as UnitRow;
    expect(findOverlaps(racks, [half, { ...unit("b", "r1", 5, 1), slot: "right" } as UnitRow])).toHaveLength(0);
    expect(findOverlaps(racks, [half, { ...unit("b", "r1", 6, 1), slot: "right" } as UnitRow])).toHaveLength(0);
    expect(findOverlaps(racks, [half, { ...unit("b", "r1", 5, 1, "rear"), slot: "right" } as UnitRow])).toHaveLength(0);
    expect(findOverlaps(racks, [half, { ...unit("b", "r1", 5, 1, "rear"), slot: "left" } as UnitRow])).toHaveLength(0);
    expect(findOverlaps(racks, [half, { ...unit("b", "r1", 5, 1), slot: "full" } as UnitRow])).toHaveLength(1);
    expect(findOverlaps(racks, [half, { ...unit("b", "r1", 5, 1, "both"), slot: "left" } as UnitRow])).toHaveLength(1);
  });

  it("ignores units in other racks", () => {
    expect(findOverlaps([rack("r1"), rack("r2", { name: "B" })], [unit("a", "r1", 1, 2), unit("b", "r2", 1, 2)])).toEqual([]);
  });
});

describe("findHeightOverflows", () => {
  it("flags units whose end is above total_units", () => {
    const racks = [rack("r1", { totalUnits: 10 })];
    const found = findHeightOverflows(racks, [unit("ok", "r1", 9, 2), unit("bad", "r1", 10, 2), unit("bad2", "r1", 11, 1)]);
    expect(found.map(f => f.unit.id)).toEqual(["bad", "bad2"]);
    expect(found[0]?.unit.endUnit).toBe(11);
  });
});

describe("previewMerges", () => {
  const racks = [
    rack("old", { totalUnits: 10, createdAt: "2026-01-01T00:00:00.000Z" }),
    rack("dup", { site: "", totalUnits: 42, createdAt: "2026-02-01T00:00:00.000Z" }),
  ];

  it("reports overlaps and overflows against the oldest rack", () => {
    const [preview] = previewMerges(racks, [
      unit("k1", "old", 1, 2),
      unit("m1", "dup", 2, 1),
      unit("m2", "dup", 20, 2),
      unit("m3", "dup", 5, 1, "rear"),
    ]);
    expect(preview?.keepRackId).toBe("old");
    expect(preview?.removeRackIds).toEqual(["dup"]);
    expect(preview?.overlaps.map(o => [o.keep.id, o.moved.id])).toEqual([["k1", "m1"]]);
    expect(preview?.overflows.map(o => o.unit.id)).toEqual(["m2"]);
    expect(preview?.requiredTotalUnits).toBe(21);
    expect(preview?.safe).toBe(false);
  });

  it("summarizes the actual reasons", () => {
    const [both] = previewMerges(racks, [unit("k1", "old", 1, 2), unit("m1", "dup", 2, 1), unit("m2", "dup", 20, 2)]);
    expect(summarizeMerge(both!)).toBe("NOT safe to merge as is: 1 overlapping unit; keep rack is 10U, needs \u2265 21U");
    const [overlapOnly] = previewMerges(racks, [unit("k1", "old", 1, 2), unit("m1", "dup", 2, 1), unit("m2", "dup", 2, 1, "rear"), unit("m3", "dup", 1, 1)]);
    expect(summarizeMerge(overlapOnly!)).toBe("NOT safe to merge as is: 2 overlapping units");
    const [heightOnly] = previewMerges(racks, [unit("m1", "dup", 20, 2)]);
    expect(summarizeMerge(heightOnly!)).toBe("NOT safe to merge as is: keep rack is 10U, needs \u2265 21U");
    expect(summarizeMerge(previewMerges(racks, [unit("m1", "dup", 3, 2)])[0]!)).toBe("safe to merge");
  });

  it("is safe when nothing conflicts", () => {
    const [preview] = previewMerges(racks, [unit("k1", "old", 1, 2), unit("m1", "dup", 3, 2)]);
    expect(preview?.safe).toBe(true);
  });

  it("does not report overlaps that already exist inside one rack", () => {
    const [preview] = previewMerges(racks, [unit("k1", "old", 1, 2), unit("k2", "old", 2, 2)]);
    expect(preview?.overlaps).toEqual([]);
  });

  it("detects conflicts between units of two removed duplicates", () => {
    const three = [...racks, rack("dup2", { room: " ", createdAt: "2026-03-01T00:00:00.000Z" })];
    const [preview] = previewMerges(three, [unit("m1", "dup", 3, 2), unit("m2", "dup2", 4, 1)]);
    expect(preview?.overlaps.map(o => [o.keep.id, o.moved.id])).toEqual([["m1", "m2"]]);
  });
});

describe("analyzeUpgrade", () => {
  it("exits 0 when clean", () => {
    const report = analyzeUpgrade({ racks: [rack("r1")], units: [unit("a", "r1", 1, 2)], migration0008Applied: true });
    expect(report.exitCode).toBe(0);
    expect(formatReport(report)).toContain("exit 0");
  });

  it("exits 2 for warnings only", () => {
    expect(analyzeUpgrade({ racks: [rack("r1")], units: [unit("a", "r1", 1, 2), unit("b", "r1", 2, 1)], migration0008Applied: false }).exitCode).toBe(2);
    expect(analyzeUpgrade({ racks: [rack("r1", { totalUnits: 4 })], units: [unit("a", "r1", 4, 2)], migration0008Applied: false }).exitCode).toBe(2);
  });

  it("exits 1 when duplicates exist, even with warnings", () => {
    const report = analyzeUpgrade({ racks: [rack("r1"), rack("r2", { site: "" })], units: [unit("a", "r1", 1, 2), unit("b", "r1", 2, 1)], migration0008Applied: false });
    expect(report.exitCode).toBe(1);
    expect(formatReport(report)).toContain("Merge preview");
  });
});
