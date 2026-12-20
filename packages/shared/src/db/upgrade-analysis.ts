export interface RackRow {
  id: string;
  name: string;
  site: string | null;
  room: string | null;
  totalUnits: number;
  createdAt: string | Date;
}

export interface UnitRow {
  id: string;
  rackId: string;
  deviceId: string | null;
  deviceName: string | null;
  label: string | null;
  startUnit: number;
  heightUnits: number;
  face: string;
  slot?: string | null;
}

export interface UnitRef {
  id: string;
  label: string | null;
  deviceName: string | null;
  face: string;
  slot: string;
  startUnit: number;
  endUnit: number;
}

export interface DuplicateGroup {
  site: string | null;
  room: string | null;
  name: string;
  racks: Array<{ id: string; totalUnits: number; createdAt: string; rawSite: string | null; rawRoom: string | null }>;
}

export interface OverlapFinding {
  rackId: string;
  rackName: string;
  a: UnitRef;
  b: UnitRef;
}

export interface HeightFinding {
  rackId: string;
  rackName: string;
  totalUnits: number;
  unit: UnitRef;
}

export interface MergeOverlap {
  keep: UnitRef & { rackId: string };
  moved: UnitRef & { rackId: string };
}

export interface MergePreview {
  site: string | null;
  room: string | null;
  name: string;
  keepRackId: string;
  keepTotalUnits: number;
  removeRackIds: string[];
  overlaps: MergeOverlap[];
  overflows: Array<{ unit: UnitRef; fromRackId: string; keepTotalUnits: number }>;
  requiredTotalUnits: number;
  safe: boolean;
}

export interface UpgradeReport {
  migration0008Applied: boolean;
  duplicates: DuplicateGroup[];
  overlaps: OverlapFinding[];
  heightOverflows: HeightFinding[];
  mergePreviews: MergePreview[];
  exitCode: 0 | 1 | 2;
}

export function normalizeBlank(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

const toIso = (value: string | Date) => (value instanceof Date ? value.toISOString() : value);
const timeOf = (value: string | Date) => (value instanceof Date ? value.getTime() : Date.parse(value));

// Databases migrated before the slot column report no slot value; those rows behaved as full-width units.
export function normalizeSlot(value: string | null | undefined): string {
  return value === "left" || value === "right" ? value : "full";
}

export function slotsConflict(aSlot: string | null | undefined, bSlot: string | null | undefined): boolean {
  const a = normalizeSlot(aSlot);
  const b = normalizeSlot(bSlot);
  return a === "full" || b === "full" || a === b;
}

export function facesConflict(a: string, b: string): boolean {
  return a === b || a === "both" || b === "both";
}

export function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

function toRef(unit: UnitRow): UnitRef {
  return {
    id: unit.id,
    label: unit.label,
    deviceName: unit.deviceName,
    face: unit.face,
    slot: normalizeSlot(unit.slot),
    startUnit: unit.startUnit,
    endUnit: unit.startUnit + unit.heightUnits - 1,
  };
}

function unitsConflict(a: UnitRef, b: UnitRef): boolean {
  return facesConflict(a.face, b.face) && slotsConflict(a.slot, b.slot) && rangesOverlap(a.startUnit, a.endUnit, b.startUnit, b.endUnit);
}

export function oldestFirst(a: RackRow, b: RackRow): number {
  return timeOf(a.createdAt) - timeOf(b.createdAt) || a.id.localeCompare(b.id);
}

export function findDuplicateGroups(racks: RackRow[]): Array<{ site: string | null; room: string | null; name: string; rows: RackRow[] }> {
  const groups = new Map<string, { site: string | null; room: string | null; name: string; rows: RackRow[] }>();
  for (const rack of racks) {
    const site = normalizeBlank(rack.site);
    const room = normalizeBlank(rack.room);
    const key = JSON.stringify([site, room, rack.name]);
    const group = groups.get(key) ?? { site, room, name: rack.name, rows: [] };
    group.rows.push(rack);
    groups.set(key, group);
  }
  return [...groups.values()]
    .filter(group => group.rows.length > 1)
    .map(group => ({ ...group, rows: [...group.rows].sort(oldestFirst) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function findDuplicates(racks: RackRow[]): DuplicateGroup[] {
  return findDuplicateGroups(racks).map(group => ({
    site: group.site,
    room: group.room,
    name: group.name,
    racks: group.rows.map(rack => ({ id: rack.id, totalUnits: rack.totalUnits, createdAt: toIso(rack.createdAt), rawSite: rack.site, rawRoom: rack.room })),
  }));
}

export function findOverlaps(racks: RackRow[], units: UnitRow[]): OverlapFinding[] {
  const findings: OverlapFinding[] = [];
  for (const rack of racks) {
    const inRack = units.filter(unit => unit.rackId === rack.id).map(toRef).sort((a, b) => a.startUnit - b.startUnit || a.id.localeCompare(b.id));
    for (let i = 0; i < inRack.length; i++) {
      for (let j = i + 1; j < inRack.length; j++) {
        if (unitsConflict(inRack[i]!, inRack[j]!)) findings.push({ rackId: rack.id, rackName: rack.name, a: inRack[i]!, b: inRack[j]! });
      }
    }
  }
  return findings;
}

export function findHeightOverflows(racks: RackRow[], units: UnitRow[]): HeightFinding[] {
  const byId = new Map(racks.map(rack => [rack.id, rack]));
  const findings: HeightFinding[] = [];
  for (const unit of units) {
    const rack = byId.get(unit.rackId);
    if (rack && unit.startUnit + unit.heightUnits - 1 > rack.totalUnits) {
      findings.push({ rackId: rack.id, rackName: rack.name, totalUnits: rack.totalUnits, unit: toRef(unit) });
    }
  }
  return findings;
}

export function previewMerges(racks: RackRow[], units: UnitRow[]): MergePreview[] {
  return findDuplicateGroups(racks).map(group => {
    const [keep, ...others] = group.rows as [RackRow, ...RackRow[]];
    const placed: Array<UnitRef & { rackId: string }> = units.filter(unit => unit.rackId === keep.id).map(unit => ({ ...toRef(unit), rackId: keep.id }));
    const overlaps: MergeOverlap[] = [];
    const overflows: MergePreview["overflows"] = [];
    let required = keep.totalUnits;
    for (const rack of others) {
      const moving = units.filter(unit => unit.rackId === rack.id).map(unit => ({ ...toRef(unit), rackId: rack.id }));
      for (const moved of moving) {
        for (const existing of placed) {
          if (existing.rackId !== moved.rackId && unitsConflict(existing, moved)) overlaps.push({ keep: existing, moved });
        }
        required = Math.max(required, moved.endUnit);
        if (moved.endUnit > keep.totalUnits) overflows.push({ unit: moved, fromRackId: rack.id, keepTotalUnits: keep.totalUnits });
      }
      placed.push(...moving);
    }
    return {
      site: group.site,
      room: group.room,
      name: group.name,
      keepRackId: keep.id,
      keepTotalUnits: keep.totalUnits,
      removeRackIds: others.map(rack => rack.id),
      overlaps,
      overflows,
      requiredTotalUnits: required,
      safe: overlaps.length === 0 && overflows.length === 0,
    };
  });
}

export function analyzeUpgrade(input: { racks: RackRow[]; units: UnitRow[]; migration0008Applied: boolean }): UpgradeReport {
  const duplicates = findDuplicates(input.racks);
  const overlaps = findOverlaps(input.racks, input.units);
  const heightOverflows = findHeightOverflows(input.racks, input.units);
  return {
    migration0008Applied: input.migration0008Applied,
    duplicates,
    overlaps,
    heightOverflows,
    mergePreviews: previewMerges(input.racks, input.units),
    exitCode: duplicates.length > 0 ? 1 : overlaps.length > 0 || heightOverflows.length > 0 ? 2 : 0,
  };
}

function unitText(unit: UnitRef): string {
  const what = [unit.label, unit.deviceName].filter(Boolean).join(" / ") || "(unnamed)";
  const slot = unit.slot === "full" ? "" : ` ${unit.slot}`;
  return `${unit.id} "${what}" ${unit.face} U${unit.startUnit}-${unit.endUnit}${slot}`;
}

export function summarizeMerge(preview: MergePreview): string {
  if (preview.safe) return "safe to merge";
  const reasons: string[] = [];
  if (preview.overlaps.length > 0) reasons.push(`${preview.overlaps.length} overlapping unit${preview.overlaps.length === 1 ? "" : "s"}`);
  if (preview.requiredTotalUnits > preview.keepTotalUnits) reasons.push(`keep rack is ${preview.keepTotalUnits}U, needs \u2265 ${preview.requiredTotalUnits}U`);
  return `NOT safe to merge as is: ${reasons.join("; ")}`;
}

export function formatReport(report: UpgradeReport): string {
  const lines: string[] = [];
  lines.push(`Migration 0008 applied: ${report.migration0008Applied ? "yes" : "no"}`);
  lines.push("");
  lines.push(`Duplicate racks (blocking): ${report.duplicates.length}`);
  for (const group of report.duplicates) {
    lines.push(`  ${group.site ?? "(no site)"} / ${group.room ?? "(no room)"} / ${group.name}`);
    for (const rack of group.racks) lines.push(`    - ${rack.id} (${rack.totalUnits}U, created ${rack.createdAt})`);
  }
  lines.push("");
  lines.push(`Overlapping units (warning): ${report.overlaps.length}`);
  for (const item of report.overlaps) {
    lines.push(`  ${item.rackName} (${item.rackId})`);
    lines.push(`    - ${unitText(item.a)}`);
    lines.push(`      overlaps ${unitText(item.b)}`);
  }
  lines.push("");
  lines.push(`Units exceeding rack height (warning): ${report.heightOverflows.length}`);
  for (const item of report.heightOverflows) {
    lines.push(`  ${item.rackName} (${item.rackId}, ${item.totalUnits}U): ${unitText(item.unit)}`);
  }
  if (report.mergePreviews.length > 0) {
    lines.push("");
    lines.push("Merge preview (units of duplicates moved into the oldest rack):");
    for (const preview of report.mergePreviews) {
      lines.push(`  ${preview.site ?? "(no site)"} / ${preview.room ?? "(no room)"} / ${preview.name}: keep ${preview.keepRackId} (${preview.keepTotalUnits}U) <- ${preview.removeRackIds.join(", ")}`);
      lines.push(`    ${summarizeMerge(preview)}`);
      for (const item of preview.overlaps) lines.push(`    overlap: ${unitText(item.keep)} (rack ${item.keep.rackId}) vs ${unitText(item.moved)} (rack ${item.moved.rackId})`);
      for (const item of preview.overflows) lines.push(`    too tall for ${item.keepTotalUnits}U: ${unitText(item.unit)} (rack ${item.fromRackId})`);
    }
  }
  lines.push("");
  lines.push(report.exitCode === 0 ? "Result: clean (exit 0)" : report.exitCode === 1 ? "Result: blocking issues, migration 0008 would fail (exit 1)" : "Result: warnings only (exit 2)");
  return lines.join("\n");
}
