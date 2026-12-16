import type { RackFace, RackUnit } from "./types";

export const UNIT_HEIGHT_PX = 28;

export function rackRowIndex(startUnit: number, heightUnits: number, totalUnits: number, descending: boolean) {
  return descending ? startUnit - 1 : totalUnits - (startUnit + heightUnits - 1);
}

export function unitsForFace<T extends Pick<RackUnit, "face">>(units: T[], face: Exclude<RackFace, "both">) {
  return units.filter(unit => unit.face === face || unit.face === "both");
}

export function freeUnits(units: Array<Pick<RackUnit, "startUnit" | "heightUnits" | "face">>, totalUnits: number, face: Exclude<RackFace, "both">) {
  const occupied = new Set<number>();
  for (const unit of unitsForFace(units, face)) {
    for (let index = 0; index < unit.heightUnits; index += 1) occupied.add(unit.startUnit + index);
  }
  return Array.from({ length: totalUnits }, (_, index) => index + 1).filter(unit => !occupied.has(unit));
}

export function unitLabelRange(startUnit: number, heightUnits: number) {
  return heightUnits > 1 ? `U${startUnit}–U${startUnit + heightUnits - 1}` : `U${startUnit}`;
}

export function rackLocationText(placement: { rackName: string; site?: string | null; room?: string | null; startUnit: number; heightUnits: number }) {
  return [placement.site, placement.room, placement.rackName].filter(Boolean).join(" · ") + ` · ${unitLabelRange(placement.startUnit, placement.heightUnits)}`;
}
