import { describe, it, expect } from "vitest";
import { derivePhysicalLinks, filterLinksByScope, type LinkPort } from "../services/physical-links.js";

const device = (id: string, deviceId: string, name = "eth0"): LinkPort => ({ id, name, deviceId, rackUnitId: null, pairedPortId: null });
const panel = (id: string, unit: string, name: string, pairedPortId: string | null): LinkPort => ({ id, name, deviceId: null, rackUnitId: unit, pairedPortId });
const cable = (id: string, portAId: string, portBId: string) => ({ id, portAId, portBId });
const labels = new Map([["u1", "PP-1"], ["u2", "PP-2"]]);

describe("derivePhysicalLinks", () => {
  it("links two devices through a direct cable", () => {
    const links = derivePhysicalLinks([device("p1", "d1", "eth1"), device("p2", "d2", "Gi0/1")], [cable("c1", "p1", "p2")], labels);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ id: "p1:p2", sourceDeviceId: "d1", targetDeviceId: "d2", sourcePort: "eth1", targetPort: "Gi0/1", viaPanels: [], cableCount: 1 });
  });

  it("collapses a run through one patch panel", () => {
    const ports = [device("a", "d1"), panel("f1", "u1", "1F", "r1"), panel("r1", "u1", "1R", "f1"), device("b", "d2")];
    const links = derivePhysicalLinks(ports, [cable("c1", "a", "f1"), cable("c2", "r1", "b")], labels);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ sourceDeviceId: "d1", targetDeviceId: "d2", viaPanels: ["PP-1"], cableCount: 2 });
  });

  it("collapses a run through two patch panels", () => {
    const ports = [device("a", "d1"), panel("f1", "u1", "1F", "r1"), panel("r1", "u1", "1R", "f1"), panel("f2", "u2", "1F", "r2"), panel("r2", "u2", "1R", "f2"), device("b", "d2")];
    const links = derivePhysicalLinks(ports, [cable("c1", "a", "f1"), cable("c2", "r1", "f2"), cable("c3", "r2", "b")], labels);
    expect(links).toHaveLength(1);
    expect(links[0].viaPanels).toEqual(["PP-1", "PP-2"]);
    expect(links[0].cableCount).toBe(3);
  });

  it("orders via panels from source to target regardless of discovery side", () => {
    const ports = [device("z", "d1"), panel("f1", "u1", "1F", "r1"), panel("r1", "u1", "1R", "f1"), panel("f2", "u2", "1F", "r2"), panel("r2", "u2", "1R", "f2"), device("a", "d2")];
    const links = derivePhysicalLinks(ports, [cable("c1", "z", "f1"), cable("c2", "r1", "f2"), cable("c3", "r2", "a")], labels);
    expect(links[0]).toMatchObject({ sourceDeviceId: "d2", targetDeviceId: "d1", viaPanels: ["PP-2", "PP-1"] });
  });

  it("omits incomplete paths", () => {
    const ports = [device("a", "d1"), panel("f1", "u1", "1F", "r1"), panel("r1", "u1", "1R", "f1")];
    expect(derivePhysicalLinks(ports, [cable("c1", "a", "f1")], labels)).toEqual([]);
  });

  it("omits loops back to the same device", () => {
    expect(derivePhysicalLinks([device("a", "d1"), device("b", "d1", "eth1")], [cable("c1", "a", "b")], labels)).toEqual([]);
  });

  it("dedupes the same link found from both ends", () => {
    const ports = [device("a", "d1"), panel("f1", "u1", "1F", "r1"), panel("r1", "u1", "1R", "f1"), device("b", "d2")];
    const cablesList = [cable("c1", "a", "f1"), cable("c2", "r1", "b")];
    expect(derivePhysicalLinks(ports, cablesList, labels)).toHaveLength(1);
    expect(derivePhysicalLinks([...ports].reverse(), cablesList, labels)).toHaveLength(1);
  });
});

describe("filterLinksByScope", () => {
  const link = (id: string, s: string, t: string) => ({ id, sourceDeviceId: s, targetDeviceId: t, sourcePort: "", targetPort: "", viaPanels: [], cableCount: 1 });
  const links = [link("1", "d1", "d2"), link("2", "d1", "d3")];

  it("returns everything for unrestricted users", () => {
    expect(filterLinksByScope(links, null)).toHaveLength(2);
  });

  it("requires both ends to be in scope", () => {
    expect(filterLinksByScope(links, ["d1", "d2"]).map(item => item.id)).toEqual(["1"]);
    expect(filterLinksByScope(links, ["d1"])).toEqual([]);
    expect(filterLinksByScope(links, [])).toEqual([]);
  });
});
