import { describe, expect, it } from "vitest";
import type { SuggestionRunIssue } from "@netpulse/shared";
import { filterIssuesByScope, selectRunsToPrune, summarizeRun } from "../services/cable-suggestion-runs.js";

const issue = (edgeId: string, sourceDeviceId: string, targetDeviceId: string): SuggestionRunIssue => ({ edgeId, reason: "port_not_found", sourceDeviceId, targetDeviceId, sourceDeviceName: null, targetDeviceName: null, localPort: null, remotePort: null, inferred: false });

describe("Run issue scope filtering", () => {
  const issues = [issue("1", "a", "b"), issue("2", "a", "c"), issue("3", "c", "d")];
  it("returns everything for unrestricted users", () => expect(filterIssuesByScope(issues, null)).toBe(issues));
  it("drops issues touching devices outside the scope", () => {
    expect(filterIssuesByScope(issues, ["a", "b", "c"]).map(item => item.edgeId)).toEqual(["1", "2"]);
    expect(filterIssuesByScope(issues, [])).toEqual([]);
  });
  it("recomputes only the counts in the summary", () => {
    const run = { id: "r", trigger: "manual", userId: null, edges: 9, created: 1, removed: 2, conflicts: [issue("1", "a", "b")], unmatched: issues, createdAt: new Date() };
    const { summary } = summarizeRun(run, ["a", "b"]);
    expect(summary).toMatchObject({ edges: 9, created: 1, removed: 2, conflictCount: 1, unmatchedCount: 1 });
  });
});

describe("Run retention", () => {
  const now = new Date("2026-12-18T00:00:00Z");
  const at = (days: number) => new Date(now.getTime() - days * 86_400_000);
  it("removes runs older than 30 days", () => {
    expect(selectRunsToPrune([{ id: "new", createdAt: at(1) }, { id: "old", createdAt: at(31) }, { id: "edge", createdAt: at(29) }], now)).toEqual(["old"]);
  });
  it("keeps only the newest 100", () => {
    const runs = Array.from({ length: 105 }, (_, index) => ({ id: `r${index}`, createdAt: new Date(now.getTime() - index * 60_000) }));
    const pruned = selectRunsToPrune(runs, now);
    expect(pruned).toEqual(["r100", "r101", "r102", "r103", "r104"]);
  });
});
