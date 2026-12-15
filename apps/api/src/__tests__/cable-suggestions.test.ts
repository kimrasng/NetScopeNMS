import { describe, it, expect } from "vitest";
import { normalizePortName, planCableSuggestions, type SuggestionCable, type SuggestionEdge, type SuggestionPort } from "../services/cable-suggestions.js";

const ports: SuggestionPort[] = [
  { id: "sw1-gi1", deviceId: "sw1", name: "GigabitEthernet1/0/1", label: null },
  { id: "sw1-gi2", deviceId: "sw1", name: "GigabitEthernet1/0/2", label: null },
  { id: "srv1-eth0", deviceId: "srv1", name: "eth0", label: null },
  { id: "srv2-nic", deviceId: "srv2", name: "enp1s0", label: "Gi1/0/2" },
];

const edge = (id: string, sourceDeviceId: string, localPort: string, targetDeviceId: string, remotePort: string): SuggestionEdge => ({ id, sourceDeviceId, localPort, targetDeviceId, remotePort });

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
    const plan = planCableSuggestions([edge("e1", "sw1", "Gi1/0/1", "srv1", "eth0")], ports, []);
    expect(plan.suggestions).toEqual([{ portAId: "sw1-gi1", portBId: "srv1-eth0", edgeId: "e1" }]);
  });

  it("falls back to the port label", () => {
    const plan = planCableSuggestions([edge("e1", "sw1", "Gi1/0/1", "srv2", "Gi1/0/2")], ports, []);
    expect(plan.suggestions[0]?.portBId).toBe("srv2-nic");
  });

  it("deduplicates the same link reported from both ends", () => {
    const plan = planCableSuggestions([edge("e1", "sw1", "Gi1/0/1", "srv1", "eth0"), edge("e2", "srv1", "eth0", "sw1", "Gi1/0/1")], ports, []);
    expect(plan.suggestions).toHaveLength(1);
  });

  it("skips links that already have a cable in any state", () => {
    for (const status of ["confirmed", "suggested", "rejected"]) {
      const cables: SuggestionCable[] = [{ id: "c1", portAId: "srv1-eth0", portBId: "sw1-gi1", status }];
      const plan = planCableSuggestions([edge("e1", "sw1", "Gi1/0/1", "srv1", "eth0")], ports, cables);
      expect(plan.suggestions).toEqual([]);
      expect(plan.conflicts).toEqual([]);
    }
  });

  it("reports a conflict when LLDP disagrees with a confirmed cable", () => {
    const cables: SuggestionCable[] = [{ id: "c1", portAId: "sw1-gi1", portBId: "srv2-nic", status: "confirmed" }];
    const plan = planCableSuggestions([edge("e1", "sw1", "Gi1/0/1", "srv1", "eth0")], ports, cables);
    expect(plan.suggestions).toEqual([]);
    expect(plan.conflicts).toEqual([{ edgeId: "e1", portAId: "sw1-gi1", portBId: "srv1-eth0", reason: "port_in_use" }]);
  });

  it("reports edges whose ports are not registered", () => {
    const plan = planCableSuggestions([edge("e1", "sw1", "Gi1/0/9", "srv1", "eth0")], ports, []);
    expect(plan.unmatched).toEqual([{ edgeId: "e1", reason: "port_not_found" }]);
  });
});
