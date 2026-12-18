import type { SuggestionRunIssue } from "@netpulse/shared";

export const RUN_RETENTION_DAYS = 30;
export const RUN_RETENTION_COUNT = 100;

function maskConflictPeer(issue: SuggestionRunIssue, allowed: Set<string>): SuggestionRunIssue {
  const hasPeer = issue.conflictingCableId !== undefined || issue.conflictingPeer !== undefined;
  if (!hasPeer) return issue;
  const peerDeviceId = issue.conflictingPeerDeviceId;
  if (peerDeviceId === null) return issue;
  if (peerDeviceId !== undefined && allowed.has(peerDeviceId)) return issue;
  const { conflictingCableId: _cable, conflictingPeerDeviceId: _peer, conflictingVia: _via, ...rest } = issue;
  return { ...rest, conflictingPeer: null, conflictingPeerRestricted: true };
}

export function filterIssuesByScope(issues: SuggestionRunIssue[], allowedDeviceIds: string[] | null): SuggestionRunIssue[] {
  if (allowedDeviceIds === null) return issues;
  const allowed = new Set(allowedDeviceIds);
  return issues
    .filter(issue => allowed.has(issue.sourceDeviceId) && allowed.has(issue.targetDeviceId))
    .map(issue => maskConflictPeer(issue, allowed));
}

export function issueSignature(conflicts: SuggestionRunIssue[], unmatched: SuggestionRunIssue[]): string {
  return [...conflicts, ...unmatched]
    .map(issue => `${issue.reason}|${issue.edgeId}|${issue.portAId ?? ""}|${issue.portBId ?? ""}`)
    .sort()
    .join("\n");
}

export interface RunRow {
  id: string;
  trigger: string;
  userId: string | null;
  edges: number;
  created: number;
  removed: number;
  conflicts: SuggestionRunIssue[];
  unmatched: SuggestionRunIssue[];
  createdAt: Date;
}

export interface RunSummary {
  id: string;
  trigger: string;
  userId: string | null;
  edges: number | null;
  created: number | null;
  removed: number | null;
  conflictCount: number;
  unmatchedCount: number;
  createdAt: Date;
}

export function summarizeRun(run: RunRow, allowedDeviceIds: string[] | null, role?: string) {
  const restricted = allowedDeviceIds !== null;
  const conflicts = filterIssuesByScope(run.conflicts, allowedDeviceIds);
  const unmatched = filterIssuesByScope(run.unmatched, allowedDeviceIds);
  const summary: RunSummary = {
    id: run.id,
    trigger: run.trigger,
    userId: role === "super_admin" || role === "admin" ? run.userId : null,
    edges: restricted ? null : run.edges,
    created: restricted ? null : run.created,
    removed: restricted ? null : run.removed,
    conflictCount: conflicts.length,
    unmatchedCount: unmatched.length,
    createdAt: run.createdAt,
  };
  return { summary, conflicts, unmatched };
}
