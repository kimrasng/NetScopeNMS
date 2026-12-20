import type { TopologyPlacement } from "./types";

// ─── Rack-grouped topology layout ──────────────────────
// Arranges nodes in one column per rack, devices ordered by their rack unit
// position; devices without a rack placement fall into a trailing "unplaced"
// column. Pure and deterministic so it is unit-testable and needs no extra
// server request.

export interface RackLayoutPosition { x: number; y: number }
export interface RackLayoutGroup { rackId: string; name: string; x: number; y: number; deviceCount: number; deviceIds: string[] }
export interface RackGroupLayoutResult {
  positions: Map<string, RackLayoutPosition>;
  groups: RackLayoutGroup[];
  unplacedGroup: RackLayoutGroup | null;
  unplacedIds: string[];
}

export const RACK_COLUMN_SPACING = 280;
export const RACK_NODE_SPACING = 110;
export const RACK_ROW_SPACING = 80;
export const RACK_COLUMNS_PER_ROW = 6;
export const UNPLACED_GROUP_ID = "__unplaced__";
// Unplaced devices flow in a compact grid instead of one endless column, so
// the arrangement still fits the viewport at the topology minimum zoom.
export const UNPLACED_COLUMNS = 4;

export function rackGroupLayout(
  devices: ReadonlyArray<{ id: string }>,
  placements: ReadonlyArray<Pick<TopologyPlacement, "deviceId" | "rackId" | "rackName" | "startUnit">> | undefined,
  columnsPerRow = RACK_COLUMNS_PER_ROW,
): RackGroupLayoutResult {
  const placementByDevice = new Map((placements ?? []).map(placement => [placement.deviceId, placement]));
  const byRack = new Map<string, { name: string; members: Array<{ id: string; startUnit: number; deviceId: string }> }>();
  const unplaced: string[] = [];
  for (const device of devices) {
    const placement = placementByDevice.get(device.id);
    if (!placement?.rackId) { unplaced.push(device.id); continue; }
    let group = byRack.get(placement.rackId);
    if (!group) { group = { name: placement.rackName, members: [] }; byRack.set(placement.rackId, group); }
    group.members.push({ id: device.id, startUnit: placement.startUnit, deviceId: placement.deviceId });
  }
  const sorted = [...byRack.entries()].sort(([rackA], [rackB]) => {
    const groupA = byRack.get(rackA)!, groupB = byRack.get(rackB)!;
    return groupA.name.localeCompare(groupB.name) || rackA.localeCompare(rackB);
  });
  for (const group of sorted) group[1].members.sort((a, b) => a.startUnit - b.startUnit || a.id.localeCompare(b.id));

  const positions = new Map<string, RackLayoutPosition>();
  const groups: RackLayoutGroup[] = [];
  let rowStartY = 0;
  let rowMaxHeight = 0;
  let index = 0;
  const placeGroup = (rackId: string, name: string, members: Array<{ id: string; startUnit: number; deviceId: string }>) => {
    if (index % columnsPerRow === 0 && index > 0) {
      rowStartY += rowMaxHeight * RACK_NODE_SPACING + RACK_ROW_SPACING;
      rowMaxHeight = 0;
    }
    const x = (index % columnsPerRow) * RACK_COLUMN_SPACING;
    for (let row = 0; row < members.length; row++) positions.set(members[row].id, { x, y: rowStartY + row * RACK_NODE_SPACING });
    groups.push({ rackId, name, x, y: rowStartY, deviceCount: members.length, deviceIds: members.map(member => member.id) });
    rowMaxHeight = Math.max(rowMaxHeight, members.length);
    index += 1;
  };
  for (const [rackId, group] of sorted) placeGroup(rackId, group.name, group.members);
  let unplacedGroup: RackLayoutGroup | null = null;
  if (unplaced.length > 0) {
    if (index % columnsPerRow === 0 && index > 0) {
      rowStartY += rowMaxHeight * RACK_NODE_SPACING + RACK_ROW_SPACING;
    }
    const x = (index % columnsPerRow) * RACK_COLUMN_SPACING;
    unplaced.forEach((id, position) => {
      positions.set(id, { x: x + (position % UNPLACED_COLUMNS) * RACK_COLUMN_SPACING, y: rowStartY + Math.floor(position / UNPLACED_COLUMNS) * RACK_NODE_SPACING });
    });
    unplacedGroup = { rackId: UNPLACED_GROUP_ID, name: UNPLACED_GROUP_ID, x, y: rowStartY, deviceCount: unplaced.length, deviceIds: unplaced };
  }
  return { positions, groups, unplacedGroup, unplacedIds: unplaced };
}
