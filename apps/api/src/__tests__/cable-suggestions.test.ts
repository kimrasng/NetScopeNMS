import { describe, it, expect } from "vitest";
import { normalizePortName, pairKey, portOrNull, planCableSuggestions, selectStaleSuggestions, type SuggestionCable, type SuggestionEdge, type SuggestionPort } from "../services/cable-suggestions.js";

const ports: SuggestionPort[] = [
  { id: "sw1-gi1", deviceId: "sw1", name: "GigabitEthernet1/0/1", label: null },
  { id: "sw1-gi2", deviceId: "sw1", name: "GigabitEthernet1/0/2", label: null },
  { id: "srv1-eth0", deviceId: "srv1", name: "eth0", label: null },
  { id: "srv2-nic", deviceId: "srv2", name: "enp1s0", label: "Gi1/0/2" },
];

const NOW = new Date("2026-12-18T00:00:00Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const edge = (id: string, sourceDeviceId: string, localPort: string, targetDeviceId: string, remotePort: string, extra: Partial<SuggestionEdge> = {}): SuggestionEdge => ({ id, sourceDeviceId, localPort, targetDeviceId, remotePort, lastSeenAt: NOW, ...extra });
const plan = (edges: SuggestionEdge[], cables: SuggestionCable[] = []) => planCableSuggestions(edges, ports, cables, { now: NOW, maxAgeDays: 7 });

describe("Port name normalization", () => {
  it.each([
    ["GigabitEthernet1/0/1", "gi1/0/1"],
    ["Gi1/0/1", "gi1/0/1"],
    [" Gi 1/0/1 ", "gi1/0/1"],
    ["TenGigabitEthernet1/1", "te1/1"],
    ["Ethernet1/1", "eth1/1"],
    ["ge-0/0/1", "ge-0/0/1"],
  ])("normalizes %s", (input, expected) => expect(normalizePortName(input)).toBe(expected));
});

describe("Cable suggestion planning", () => {
  it("matches LLDP edges to ports across naming styles", () => {
    const result = plan([edge("e1", "sw1", "Gi1/0/1", "srv1", "eth0")]);
    expect(result.suggestions).toEqual([{ portAId: "sw1-gi1", portBId: "srv1-eth0", edgeId: "e1", source: "lldp" }]);
  });

  it("falls back to the port label", () => {
    const result = plan([edge("e1", "sw1", "Gi1/0/1", "srv2", "Gi1/0/2")]);
    expect(result.suggestions[0]?.portBId).toBe("srv2-nic");
  });

  it("deduplicates the same link reported from both ends", () => {
    const result = plan([edge("e1", "sw1", "Gi1/0/1", "srv1", "eth0"), edge("e2", "srv1", "eth0", "sw1", "Gi1/0/1")]);
    expect(result.suggestions).toHaveLength(1);
  });

  it("skips links that already have a cable in any state", () => {
    for (const status of ["confirmed", "suggested", "rejected"]) {
      const cables: SuggestionCable[] = [{ id: "c1", portAId: "srv1-eth0", portBId: "sw1-gi1", status }];
      const result = plan([edge("e1", "sw1", "Gi1/0/1", "srv1", "eth0")], cables);
      expect(result.suggestions).toEqual([]);
      expect(result.conflicts).toEqual([]);
    }
  });

  it("reports a conflict when LLDP disagrees with a confirmed cable", () => {
    const cables: SuggestionCable[] = [{ id: "c1", portAId: "sw1-gi1", portBId: "srv2-nic", status: "confirmed" }];
    const result = plan([edge("e1", "sw1", "Gi1/0/1", "srv1", "eth0")], cables);
    expect(result.suggestions).toEqual([]);
    expect(result.conflicts).toEqual([{ edgeId: "e1", portAId: "sw1-gi1", portBId: "srv1-eth0", reason: "port_in_use", conflictingCableId: "c1" }]);
  });

  it("reports edges whose ports are not registered", () => {
    const result = plan([edge("e1", "sw1", "Gi1/0/9", "srv1", "eth0")]);
    expect(result.unmatched).toEqual([{ edgeId: "e1", reason: "port_not_found", inferred: false }]);
  });

  it("reports fresh edges without a local port and counts them", () => {
    const result = plan([edge("e1", "sw1", "", "srv1", "eth0"), edge("e2", "sw1", "  ", "srv1", "eth0", { lastSeenAt: daysAgo(30) })]);
    expect(result.suggestions).toEqual([]);
    expect(result.unmatched).toEqual([{ edgeId: "e1", reason: "local_port_unknown", inferred: false }]);
    expect(result.checkedEdges).toBe(1);
  });

  it("only counts edges seen within the max age", () => {
    const fresh = plan([edge("e1", "sw1", "Gi1/0/1", "srv1", "eth0", { lastSeenAt: daysAgo(6) })]);
    expect(fresh.suggestions).toHaveLength(1);
    expect(fresh.checkedEdges).toBe(1);
    const stale = plan([edge("e1", "sw1", "Gi1/0/1", "srv1", "eth0", { lastSeenAt: daysAgo(8) })]);
    expect(stale.suggestions).toEqual([]);
    expect(stale.checkedEdges).toBe(0);
    expect(stale.supportedPairs.size).toBe(0);
  });

  it("includes pairs that already have a cable in the supported set", () => {
    const cables: SuggestionCable[] = [{ id: "c1", portAId: "srv1-eth0", portBId: "sw1-gi1", status: "suggested" }];
    const result = plan([edge("e1", "sw1", "Gi1/0/1", "srv1", "eth0")], cables);
    expect(result.supportedPairs).toEqual(new Set([pairKey("sw1-gi1", "srv1-eth0")]));
  });

  it("selects suggestions whose pair is no longer supported", () => {
    const supported = new Set([pairKey("a", "b")]);
    expect(selectStaleSuggestions([{ id: "1", portAId: "b", portBId: "a" }, { id: "2", portAId: "a", portBId: "c" }], supported)).toEqual(["2"]);
  });

  it("marks suggestions from inferred local ports", () => {
    const result = plan([edge("e1", "sw1", "Gi1/0/1", "srv1", "eth0", { localPortInferred: true })]);
    expect(result.suggestions[0]?.source).toBe("lldp_inferred");
  });

  it("prefers a non-inferred edge for the same link", () => {
    const result = plan([edge("e1", "sw1", "Gi1/0/1", "srv1", "eth0", { localPortInferred: true }), edge("e2", "srv1", "eth0", "sw1", "Gi1/0/1")]);
    expect(result.suggestions).toEqual([{ portAId: "srv1-eth0", portBId: "sw1-gi1", edgeId: "e2", source: "lldp" }]);
  });

  it("reports unresolved inferred local ports separately", () => {
    const result = plan([edge("e1", "sw1", "Gi1/0/9", "srv1", "eth0", { localPortInferred: true })]);
    expect(result.unmatched).toEqual([{ edgeId: "e1", reason: "inferred_port_unresolved", inferred: true }]);
  });

  it("normalizes blank ports to null for issues", () => {
    expect(portOrNull("")).toBeNull();
    expect(portOrNull("  ")).toBeNull();
    expect(portOrNull(undefined)).toBeNull();
    expect(portOrNull("Gi1/0/3")).toBe("Gi1/0/3");
  });

  describe("existing cables for a pair", () => {
    const e = edge("e1", "sw1", "Gi1/0/1", "srv1", "eth0");
    const pair = { portAId: "sw1-gi1", portBId: "srv1-eth0" };
    const other = { id: "c-other", portAId: "sw1-gi1", portBId: "srv2-nic", status: "confirmed" };

    it("reports a conflict and drops support when a pending suggestion's port is taken", () => {
      const result = plan([e], [{ id: "c1", ...pair, status: "suggested", source: "lldp" }, other]);
      expect(result.conflicts).toEqual([{ edgeId: "e1", portAId: "sw1-gi1", portBId: "srv1-eth0", reason: "port_in_use", conflictingCableId: "c-other" }]);
      expect(result.supportedPairs.has(pairKey("sw1-gi1", "srv1-eth0"))).toBe(false);
      expect(result.suggestions).toEqual([]);
    });

    it("skips silently when the same pair is already confirmed", () => {
      const result = plan([e], [{ id: "c1", ...pair, status: "confirmed", source: "lldp" }]);
      expect(result.conflicts).toEqual([]);
      expect(result.suggestions).toEqual([]);
      expect(result.supportedPairs.has(pairKey("sw1-gi1", "srv1-eth0"))).toBe(true);
    });

    it("skips silently when the pair was rejected", () => {
      const result = plan([e], [{ id: "c1", ...pair, status: "rejected", source: "lldp" }, other]);
      expect(result.conflicts).toEqual([]);
      expect(result.suggestions).toEqual([]);
    });

    it("keeps a pending suggestion whose ports are free without inserting a new one", () => {
      const result = plan([e], [{ id: "c1", ...pair, status: "suggested", source: "lldp" }]);
      expect(result.conflicts).toEqual([]);
      expect(result.suggestions).toEqual([]);
      expect(result.supportedPairs.has(pairKey("sw1-gi1", "srv1-eth0"))).toBe(true);
    });
  });
});
