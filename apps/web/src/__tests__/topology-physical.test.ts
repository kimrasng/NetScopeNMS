import { describe, it, expect } from "vitest";
import { buildFlowEdges, indexPlacements, layerLinkPairs, physicalLinkLabel, placementLine, placementTooltip } from "@/lib/topology-physical";
import type { PhysicalLink, TopologyPlacement } from "@/lib/types";

const link: PhysicalLink = { id: "p1:p2", sourceDeviceId: "d1", targetDeviceId: "d2", sourcePort: "eth1", targetPort: "Gi0/1", viaPanels: [], cableCount: 1 };
const viaLink: PhysicalLink = { ...link, id: "p3:p4", viaPanels: ["PP-1", "PP-2"] };
const logical = { id: "e1", sourceDeviceId: "d1", targetDeviceId: "d3", sourcePort: "", discoveryMethod: "lldp" };
const styles = { physical: { strokeDasharray: "6 4" }, physicalLabel: {} };
const base = { logical: [logical], physical: [link, viaLink], visibleIds: new Set(["d1", "d2", "d3"]), deviceName: (id: string) => id, logicalLabel: () => "LLDP", viaWord: "via", styles };

describe("physicalLinkLabel", () => {
  it("shows both ports", () => expect(physicalLinkLabel(link, "via")).toBe("eth1 ↔ Gi0/1"));
  it("adds a via hint for patch panels", () => expect(physicalLinkLabel(viaLink, "via")).toBe("eth1 ↔ Gi0/1 · via PP-1, PP-2"));
});

describe("placement text", () => {
  const placement: TopologyPlacement = { deviceId: "d1", rackId: "r1", rackName: "Rack A3", site: "HQ", room: "DC1", startUnit: 12, heightUnits: 2, face: "front" };
  it("formats the short line", () => expect(placementLine(placement)).toBe("Rack A3 · U12–U13"));
  it("formats the tooltip with site and room", () => expect(placementTooltip(placement)).toBe("HQ · DC1 · Rack A3 · U12–U13"));
  it("indexes placements by device", () => expect(indexPlacements([placement]).get("d1")).toBe(placement));
  it("tolerates missing placements", () => expect(indexPlacements(undefined).size).toBe(0));
});

describe("buildFlowEdges", () => {
  it("draws only logical edges in logical mode", () => {
    expect(buildFlowEdges({ ...base, layer: "logical" }).map(edge => edge.id)).toEqual(["e1"]);
  });

  it("draws only physical edges with distinct style in physical mode", () => {
    const edges = buildFlowEdges({ ...base, layer: "physical" });
    expect(edges.map(edge => edge.id)).toEqual(["physical:p1:p2", "physical:p3:p4"]);
    expect(edges[0].style).toEqual(styles.physical);
    expect(edges[0].type).toBe("default");
  });

  it("separates both kinds by route shape in both mode", () => {
    const edges = buildFlowEdges({ ...base, layer: "both" });
    expect(edges).toHaveLength(3);
    expect(edges.find(edge => edge.id === "e1")?.type).toBeUndefined();
    expect(edges.filter(edge => edge.id.startsWith("physical:")).every(edge => edge.type === "smoothstep")).toBe(true);
  });

  it("hides edges whose devices are filtered out", () => {
    const edges = buildFlowEdges({ ...base, layer: "both", visibleIds: new Set(["d1", "d2"]) });
    expect(edges.map(edge => edge.id)).toEqual(["physical:p1:p2", "physical:p3:p4"]);
  });
});

describe("layerLinkPairs", () => {
  it("combines pairs by layer", () => {
    expect(layerLinkPairs("logical", [logical], [link])).toEqual([["d1", "d3"]]);
    expect(layerLinkPairs("physical", [logical], [link])).toEqual([["d1", "d2"]]);
    expect(layerLinkPairs("both", [logical], [link])).toHaveLength(2);
  });
});
