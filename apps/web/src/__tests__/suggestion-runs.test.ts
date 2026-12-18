import { describe, expect, it } from "vitest";
import { canImportPorts, confirmedCableText, unmatchedReasonKey, formatCount, isInferredSource, isPeerRestricted, isShowingLatest, lldpSeesText, reasonLabelKey, verificationTitleKey } from "../lib/suggestion-runs";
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

describe("patch panel verification helpers", () => {
  it("labels the soft mismatch reason", () => {
    expect(reasonLabelKey("confirmed_path_port_mismatch")).toMatch(/confirmed cable path/);
    expect(canImportPorts("confirmed_path_port_mismatch")).toBe(false);
  });
  it("shows the panels the confirmed path passes through", () => {
    expect(confirmedCableText({ conflictingPeer: "QA-Rocky · eth5", conflictingVia: ["PP-C1-01"] }, "via")).toBe("QA-Rocky · eth5 via PP-C1-01");
    expect(confirmedCableText({ conflictingPeer: "sw2 · Gi1" }, "via")).toBe("sw2 · Gi1");
  });
  it("says which side is unregistered", () => {
    expect(unmatchedReasonKey({ reason: "port_not_found", unmatchedSide: "remote" })).toBe("The remote port is not registered on the device.");
    expect(unmatchedReasonKey({ reason: "port_not_found", unmatchedSide: "both" })).toMatch(/Neither/);
    expect(unmatchedReasonKey({ reason: "port_not_found" })).toBe("The port is not registered on the device.");
    expect(unmatchedReasonKey({ reason: "same_port", unmatchedSide: "local" })).toBe("Both ends resolve to the same port.");
  });
  it("explains devices without any registered ports", () => {
    expect(unmatchedReasonKey({ reason: "inferred_port_unresolved", unmatchedSide: "local", deviceHasNoPorts: true })).toMatch(/no registered ports/);
    expect(unmatchedReasonKey({ reason: "port_not_found", unmatchedSide: "remote", deviceHasNoPorts: true })).toMatch(/no registered ports/);
    expect(unmatchedReasonKey({ reason: "same_port", deviceHasNoPorts: true })).toBe("Both ends resolve to the same port.");
  });
});

describe("verification display helpers", () => {
  it("labels local_port_unknown without offering import", () => {
    expect(reasonLabelKey("local_port_unknown")).toBe("The device did not report which local port this link uses.");
    expect(canImportPorts("local_port_unknown")).toBe(false);
  });
  it("formats null counts as a dash", () => {
    expect(formatCount(null)).toBe("—");
    expect(formatCount(0)).toBe("0");
    expect(formatCount(7)).toBe("7");
  });
  it("detects restricted peers", () => {
    expect(isPeerRestricted({ conflictingPeer: null, conflictingPeerRestricted: true })).toBe(true);
    expect(isPeerRestricted({ conflictingPeer: null })).toBe(true);
    expect(isPeerRestricted({ conflictingPeer: "sw2 · Gi1", conflictingPeerRestricted: false })).toBe(false);
  });
  it("chooses the title by selected run", () => {
    expect(isShowingLatest(null, "a")).toBe(true);
    expect(isShowingLatest("a", "a")).toBe(true);
    expect(isShowingLatest("b", "a")).toBe(false);
    expect(verificationTitleKey(true)).toBe("Latest verification");
    expect(verificationTitleKey(false)).toBe("Verification run");
  });
});
