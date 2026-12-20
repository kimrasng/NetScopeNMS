import type { RackFace, RackUnit } from "./types";

export const UNIT_HEIGHT_PX = 28;

export function rackRowIndex(startUnit: number, heightUnits: number, totalUnits: number, descending: boolean) {
  return descending ? startUnit - 1 : totalUnits - (startUnit + heightUnits - 1);
}

export function unitsForFace<T extends Pick<RackUnit, "face">>(units: T[], face: Exclude<RackFace, "both">) {
  return units.filter(unit => unit.face === face || unit.face === "both");
}

export interface FaceCoverage {
  left: boolean;
  right: boolean;
}

// Which halves of each unit number are covered on the requested face, across multi-unit spans.
export function faceCoverage(
  units: Array<Pick<RackUnit, "startUnit" | "heightUnits" | "face" | "slot">>,
  face: Exclude<RackFace, "both">,
  totalUnits: number,
): Map<number, FaceCoverage> {
  const coverage = new Map<number, FaceCoverage>();
  for (const unit of unitsForFace(units, face)) {
    const slot = unit.slot ?? "full";
    const footprint = { left: slot !== "right", right: slot !== "left" };
    for (let number = unit.startUnit; number < unit.startUnit + unit.heightUnits; number += 1) {
      const cell = coverage.get(number) ?? { left: false, right: false };
      cell.left ||= footprint.left;
      cell.right ||= footprint.right;
      coverage.set(number, cell);
    }
  }
  for (let number = 1; number <= totalUnits; number += 1) coverage.set(number, coverage.get(number) ?? { left: false, right: false });
  return coverage;
}

export function unitLabelRange(startUnit: number, heightUnits: number) {
  return heightUnits > 1 ? `U${startUnit}–U${startUnit + heightUnits - 1}` : `U${startUnit}`;
}

export function rackLocationText(placement: { rackName: string; site?: string | null; room?: string | null; startUnit: number; heightUnits: number }) {
  return [placement.site, placement.room, placement.rackName].filter(Boolean).join(" · ") + ` · ${unitLabelRange(placement.startUnit, placement.heightUnits)}`;
}
