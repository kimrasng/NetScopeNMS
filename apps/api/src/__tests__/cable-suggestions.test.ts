import { describe, it, expect } from "vitest";
import type { TraceNode } from "../services/cable-trace.js";
import { normalizePortName, pairKey, portOrNull, planCableSuggestions, selectStaleSuggestions, unmatchedDeviceHasNoPorts, type SuggestionCable, type SuggestionEdge, type SuggestionPort } from "../services/cable-suggestions.js";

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
    ["Ethernet5", "eth5"],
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

  it("prefers the first normalized port name to an earlier matching label", () => {
    const candidates = [
      { id: "label", deviceId: "srv2", name: "uplink", label: "Gi1/0/2" },
      { id: "name-first", deviceId: "srv2", name: "GigabitEthernet1/0/2", label: null },
      { id: "name-second", deviceId: "srv2", name: "Gi1/0/2", label: null },
      ...ports,
    ];
    const result = planCableSuggestions([edge("e1", "sw1", "Gi1/0/1", "srv2", "Gi1/0/2")], candidates, [], { now: NOW });
    expect(result.suggestions[0]?.portBId).toBe("name-first");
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
    expect(result.unmatched).toEqual([{ edgeId: "e1", reason: "port_not_found", inferred: false, unmatchedSide: "local" }]);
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
    expect(result.unmatched).toEqual([{ edgeId: "e1", reason: "inferred_port_unresolved", inferred: true, unmatchedSide: "local" }]);
  });

  it("flags unmatched devices that have no registered ports", () => {
    const edge = { sourceDeviceId: "sw1", targetDeviceId: "srv1" };
    expect(unmatchedDeviceHasNoPorts(edge, "local", new Set(["srv1"]))).toBe(true);
    expect(unmatchedDeviceHasNoPorts(edge, "local", new Set(["sw1"]))).toBe(false);
    expect(unmatchedDeviceHasNoPorts(edge, "remote", new Set(["sw1"]))).toBe(true);
    expect(unmatchedDeviceHasNoPorts(edge, "both", new Set(["sw1"]))).toBe(true);
    expect(unmatchedDeviceHasNoPorts(edge, undefined, new Set())).toBe(false);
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

describe("Confirmed paths through patch panels", () => {
  const node = (id: string, deviceId: string | null, name: string, pairedPortId: string | null = null): TraceNode => ({ id, deviceId, rackUnitId: deviceId ? null : "pp", name, pairedPortId });
  const linuxPorts: SuggestionPort[] = [
    { id: "ubu-ens5", deviceId: "ubu", name: "ens5", label: null },
    { id: "rocky-eth5", deviceId: "rocky", name: "eth5", label: null },
    { id: "rocky-eth6", deviceId: "rocky", name: "eth6", label: null },
    { id: "other-eth0", deviceId: "other", name: "eth0", label: null },
  ];
  const traceNodes = [
    node("ubu-ens5", "ubu", "ens5"), node("rocky-eth5", "rocky", "eth5"), node("rocky-eth6", "rocky", "eth6"), node("other-eth0", "other", "eth0"),
    node("pp-1F", null, "1F", "pp-1R"), node("pp-1R", null, "1R", "pp-1F"),
  ];
  const run = (edges: SuggestionEdge[], cables: SuggestionCable[]) => planCableSuggestions(edges, linuxPorts, cables, { now: NOW, maxAgeDays: 7, trace: { ports: traceNodes, cables: cables.filter(cable => cable.status === "confirmed") } });
  const confirmed = (id: string, a: string, b: string): SuggestionCable => ({ id, portAId: a, portBId: b, status: "confirmed" });
  const panelCables = [confirmed("c1", "ubu-ens5", "pp-1F"), confirmed("c2", "pp-1R", "rocky-eth5")];
  const lldp = (remotePort: string, target = "rocky") => edge("e1", "ubu", "ens5", target, remotePort);

  it("confirms an LLDP link whose confirmed path crosses a patch panel", () => {
    const result = run([lldp("Ethernet5")], panelCables);
    expect(result.conflicts).toEqual([]);
    expect(result.suggestions).toEqual([]);
    expect(result.confirmedViaPanel).toEqual(["e1"]);
  });

  it("handles the symmetric case where the remote side holds the cable", () => {
    const result = run([edge("e1", "rocky", "eth5", "ubu", "ens5")], panelCables);
    expect(result.conflicts).toEqual([]);
    expect(result.confirmedViaPanel).toEqual(["e1"]);
  });

  it("does not match ens5 with eth5", () => {
    const result = run([lldp("ens5")], panelCables);
    expect(result.confirmedViaPanel).toEqual([]);
    expect(result.conflicts).toEqual([expect.objectContaining({ reason: "confirmed_path_port_mismatch", peerPortId: "rocky-eth5" })]);
  });

  it("reports a soft mismatch when the path ends at another port of the neighbor", () => {
    const result = run([lldp("eth6")], panelCables);
    expect(result.confirmedViaPanel).toEqual([]);
    expect(result.suggestions).toEqual([]);
    expect(result.conflicts).toEqual([expect.objectContaining({ edgeId: "e1", reason: "confirmed_path_port_mismatch", peerPortId: "rocky-eth5", viaPortIds: ["pp-1F", "pp-1R"] })]);
  });

  it("reports a soft mismatch instead of unmatched when the neighbor port is unregistered but the path reaches the neighbor", () => {
    const result = run([lldp("Port 99")], panelCables);
    expect(result.unmatched).toEqual([]);
    expect(result.conflicts).toEqual([expect.objectContaining({ reason: "confirmed_path_port_mismatch", portAId: "ubu-ens5", peerPortId: "rocky-eth5" })]);
  });

  it("keeps a conflict naming the far end when the path ends at another device", () => {
    const cables = [confirmed("c1", "ubu-ens5", "pp-1F"), confirmed("c2", "pp-1R", "other-eth0")];
    const result = run([lldp("eth5")], cables);
    expect(result.conflicts).toEqual([expect.objectContaining({ reason: "port_in_use", conflictingCableId: "c1", peerPortId: "other-eth0", viaPortIds: ["pp-1F", "pp-1R"] })]);
  });

  it("keeps a conflict when the path is incomplete", () => {
    const result = run([lldp("eth5")], [confirmed("c1", "ubu-ens5", "pp-1F")]);
    expect(result.conflicts).toEqual([expect.objectContaining({ reason: "port_in_use", peerPortId: "pp-1R" })]);
  });

  it("records which side is unregistered", () => {
    const missing = (e: SuggestionEdge) => planCableSuggestions([e], linuxPorts, [], { now: NOW }).unmatched[0]?.unmatchedSide;
    expect(missing(edge("e1", "ubu", "ens9", "rocky", "eth5"))).toBe("local");
    expect(missing(edge("e1", "ubu", "ens5", "rocky", "eth9"))).toBe("remote");
    expect(missing(edge("e1", "ubu", "ens9", "rocky", "eth9"))).toBe("both");
  });
});
