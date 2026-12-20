import { describe, expect, it } from "vitest";
import { UNPLACED_GROUP_ID, RACK_NODE_SPACING, rackGroupLayout } from "@/lib/topology-rack-group";

const device = (id: string) => ({ id });
const placement = (deviceId: string, rackId: string, rackName: string, startUnit: number) => ({ deviceId, rackId, rackName, startUnit });

describe("rackGroupLayout", () => {
  it("groups devices into one column per rack, ordered by rack name and unit position", () => {
    const devices = ["d-a2", "d-b1", "d-a1", "d-free"].map(device);
    const placements = [
      placement("d-a1", "rackA", "Rack-B", 12),
      placement("d-a2", "rackA", "Rack-B", 4),
      placement("d-b1", "rackB", "Rack-A", 20),
    ];
    const layout = rackGroupLayout(devices, placements);
    expect(layout.groups.map(group => group.name)).toEqual(["Rack-A", "Rack-B"]);
    expect(layout.groups[0].deviceIds).toEqual(["d-b1"]);
    expect(layout.groups[1].deviceIds).toEqual(["d-a2", "d-a1"]);
    // Unit order inside the rack wins over device order.
    const rackB = layout.groups[1];
    expect(layout.positions.get("d-a2")!.y + RACK_NODE_SPACING).toBe(layout.positions.get("d-a1")!.y);
    expect(rackB.x).toBeLessThan(layout.unplacedGroup!.x);
    expect(layout.unplacedIds).toEqual(["d-free"]);
  });

  it("sorts racks with duplicate names deterministically by rack id", () => {
    const devices = ["x1", "x2"].map(device);
    const layout = rackGroupLayout(devices, [placement("x1", "rack2", "Core", 3), placement("x2", "rack1", "Core", 2)]);
    expect(layout.groups.map(group => group.rackId)).toEqual(["rack1", "rack2"]);
  });

  it("keeps every device in exactly one position", () => {
    const devices = Array.from({ length: 40 }, (_, index) => device(`d-${index}`));
    const placements = devices.slice(0, 30).map((_, index) => placement(`d-${index}`, `rack-${index % 7}`, `Rack ${index % 7}`, index));
    const layout = rackGroupLayout(devices, placements);
    const keys = [...layout.positions.keys()];
    expect(new Set(keys).size).toBe(40);
    for (const group of layout.groups) expect(group.deviceIds.length).toBe(group.deviceCount);
    expect(layout.unplacedGroup?.name).toBe(UNPLACED_GROUP_ID);
    expect(layout.unplacedGroup?.deviceCount).toBe(10);
  });

  it("wraps long rack rows instead of stretching one endless row", () => {
    const devices = Array.from({ length: 12 }, (_, index) => device(`d-${index}`));
    const placements = devices.map((_, index) => placement(`d-${index}`, `rack-${index}`, `R-${String(index).padStart(2, "0")}`, 1));
    const layout = rackGroupLayout(devices.slice().reverse(), placements, 4);
    const firstRowXs = new Set([...layout.positions.entries()].slice(0, 4).map(([, position]) => position.x));
    const laterX = [ ...layout.positions.values() ].some(position => position.x === 0 && position.y > 0);
    expect(firstRowXs.size <= 4).toBe(true);
    expect(laterX).toBe(true);
  });

  it("flows unplaced devices through a compact grid instead of one endless column", () => {
    const unplaced = Array.from({ length: 9 }, (_, index) => device(`free-${index}`));
    const layout = rackGroupLayout(unplaced, []);
    const yValues = [...layout.positions.values()].map(position => position.y);
    expect(new Set(yValues).size).toBe(3); // ceil(9 / 4) rows
    const firstRow = unplaced.slice(0, 4).map(entry => layout.positions.get(entry.id)!.y);
    expect(new Set(firstRow).size).toBe(1);
    const secondRow = unplaced.slice(4, 8).map(entry => layout.positions.get(entry.id)!.y);
    expect(secondRow[0]).toBe(firstRow[0] + RACK_NODE_SPACING);
    expect(layout.unplacedGroup?.deviceCount).toBe(9);
  });

  it("handles placements that cover none or all of the nodes", () => {
    const layout = rackGroupLayout(["only-free"].map(device), []);
    expect(layout.groups).toEqual([]);
    expect(layout.unplacedIds).toEqual(["only-free"]);
    const all = rackGroupLayout(["a"].map(device), [placement("a", "rack-1", "Rack 1", 1)]);
    expect(all.unplacedIds).toEqual([]);
    expect(all.groups).toHaveLength(1);
  });
});
