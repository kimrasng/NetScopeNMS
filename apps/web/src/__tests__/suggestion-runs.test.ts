import { describe, expect, it } from "vitest";
import { canImportPorts, isInferredSource, lldpSeesText, reasonLabelKey } from "../lib/suggestion-runs";
import type { SuggestionRunIssue } from "../lib/types";

const issue: SuggestionRunIssue = { edgeId: "e", reason: "port_in_use", sourceDeviceId: "a", targetDeviceId: "b", sourceDeviceName: "sw1", targetDeviceName: null, localPort: "Gi1/0/1", remotePort: "eth0", inferred: false };

describe("suggestion run helpers", () => {
  it("maps reason codes to message keys", () => {
    expect(reasonLabelKey("port_not_found")).toBe("The port is not registered on the device.");
    expect(reasonLabelKey("whatever")).toBe("Unknown reason");
  });
  it("offers port import only for unregistered ports", () => {
    expect(canImportPorts("port_not_found")).toBe(true);
    expect(canImportPorts("inferred_port_unresolved")).toBe(true);
    expect(canImportPorts("port_in_use")).toBe(false);
  });
  it("formats the LLDP link", () => expect(lldpSeesText(issue)).toBe("sw1 · Gi1/0/1 ↔ — · eth0"));
  it("detects inferred sources", () => {
    expect(isInferredSource("lldp_inferred")).toBe(true);
    expect(isInferredSource("lldp")).toBe(false);
  });
});
