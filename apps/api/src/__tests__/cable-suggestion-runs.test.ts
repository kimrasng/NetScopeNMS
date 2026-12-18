import { describe, expect, it } from "vitest";
import type { SuggestionRunIssue } from "@netpulse/shared";
import { filterIssuesByScope, issueSignature, summarizeRun } from "../services/cable-suggestion-runs.js";

const issue = (edgeId: string, sourceDeviceId: string, targetDeviceId: string): SuggestionRunIssue => ({ edgeId, reason: "port_not_found", sourceDeviceId, targetDeviceId, sourceDeviceName: null, targetDeviceName: null, localPort: null, remotePort: null, inferred: false });
const conflict = (edgeId: string, extra: Partial<SuggestionRunIssue>): SuggestionRunIssue => ({ ...issue(edgeId, "a", "b"), reason: "port_in_use", portAId: "p1", portBId: "p2", conflictingCableId: "c1", conflictingPeer: "oos-sw · Gi1/0/1", ...extra });

describe("Run issue scope filtering", () => {
  const issues = [issue("1", "a", "b"), issue("2", "a", "c"), issue("3", "c", "d")];
  it("returns everything for unrestricted users", () => expect(filterIssuesByScope(issues, null)).toBe(issues));
  it("drops issues touching devices outside the scope", () => {
    expect(filterIssuesByScope(issues, ["a", "b", "c"]).map(item => item.edgeId)).toEqual(["1", "2"]);
    expect(filterIssuesByScope(issues, [])).toEqual([]);
  });
});

describe("Conflict peer masking", () => {
  it("masks an out-of-scope peer for restricted users", () => {
    const [masked] = filterIssuesByScope([conflict("1", { conflictingPeerDeviceId: "oos" })], ["a", "b"]);
    expect(masked).toMatchObject({ edgeId: "1", conflictingPeer: null, conflictingPeerRestricted: true });
    expect(masked).not.toHaveProperty("conflictingCableId");
    expect(masked).not.toHaveProperty("conflictingPeerDeviceId");
  });
  it("keeps an in-scope peer visible", () => {
    const original = conflict("1", { conflictingPeerDeviceId: "b" });
    expect(filterIssuesByScope([original], ["a", "b"])).toEqual([original]);
  });
  it("keeps patch panel peers (no device id) visible", () => {
    const original = conflict("1", { conflictingPeerDeviceId: null, conflictingPeer: "Panel · 1" });
    expect(filterIssuesByScope([original], ["a", "b"])).toEqual([original]);
  });
  it("shows everything to unrestricted users", () => {
    const original = conflict("1", { conflictingPeerDeviceId: "oos" });
    expect(filterIssuesByScope([original], null)).toEqual([original]);
  });
  it("masks legacy conflicts without a peer device id for restricted users", () => {
    const [masked] = filterIssuesByScope([conflict("1", {})], ["a", "b"]);
    expect(masked).toMatchObject({ conflictingPeer: null, conflictingPeerRestricted: true });
    expect(masked).not.toHaveProperty("conflictingCableId");
  });
  it("does not touch non-conflict issues", () => {
    const original = issue("1", "a", "b");
    expect(filterIssuesByScope([original], ["a", "b"])).toEqual([original]);
  });
});

describe("Run summary", () => {
  const run = { id: "r", trigger: "manual", userId: "u1", edges: 9, created: 1, removed: 2, conflicts: [issue("1", "a", "b")], unmatched: [issue("1", "a", "b"), issue("2", "a", "c"), issue("3", "c", "d")], createdAt: new Date() };
  it("hides global counts and the user from restricted users and recomputes issue counts", () => {
    const { summary } = summarizeRun(run, ["a", "b"], "operator");
    expect(summary).toMatchObject({ userId: null, edges: null, created: null, removed: null, conflictCount: 1, unmatchedCount: 1 });
  });
  it("returns counts to unrestricted users and the user only to admins", () => {
    expect(summarizeRun(run, null, "admin").summary).toMatchObject({ userId: "u1", edges: 9, created: 1, removed: 2, conflictCount: 1, unmatchedCount: 3 });
    expect(summarizeRun(run, null, "super_admin").summary.userId).toBe("u1");
    expect(summarizeRun(run, null, "operator").summary.userId).toBeNull();
    expect(summarizeRun(run, null, "viewer").summary).toMatchObject({ userId: null, edges: 9 });
  });
});

describe("Issue signature", () => {
  it("is stable regardless of order", () => {
    const a = conflict("1", {});
    const b = issue("2", "a", "c");
    expect(issueSignature([a], [b])).toBe(issueSignature([a], [b]));
    expect(issueSignature([], [b, issue("3", "a", "b")])).toBe(issueSignature([], [issue("3", "a", "b"), b]));
  });
  it("differs when the issue set differs", () => {
    expect(issueSignature([], [issue("1", "a", "b")])).not.toBe(issueSignature([], [issue("2", "a", "b")]));
    expect(issueSignature([], [])).toBe("");
  });
});

describe("Far-end conflict masking", () => {
  const farEnd = { ...issue("1", "a", "b"), reason: "confirmed_path_port_mismatch", conflictingCableId: "c1", conflictingPeer: "sw9 · Gi1", conflictingPeerDeviceId: "far", conflictingVia: ["PP-1"] };
  it("masks a far-end device outside the user's scope, including the panel names", () => {
    const [masked] = filterIssuesByScope([farEnd], ["a", "b"]);
    expect(masked).toMatchObject({ conflictingPeer: null, conflictingPeerRestricted: true });
    expect(masked).not.toHaveProperty("conflictingVia");
    expect(masked).not.toHaveProperty("conflictingCableId");
    expect(masked).not.toHaveProperty("conflictingPeerDeviceId");
  });
  it("keeps the far end when its device is in scope", () => {
    expect(filterIssuesByScope([farEnd], ["a", "b", "far"])).toEqual([farEnd]);
  });
});
