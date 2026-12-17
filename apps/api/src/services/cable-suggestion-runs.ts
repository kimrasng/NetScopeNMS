import type { SuggestionRunIssue } from "@netpulse/shared";

export const RUN_RETENTION_DAYS = 30;
export const RUN_RETENTION_COUNT = 100;

export function filterIssuesByScope(issues: SuggestionRunIssue[], allowedDeviceIds: string[] | null): SuggestionRunIssue[] {
  if (allowedDeviceIds === null) return issues;
  const allowed = new Set(allowedDeviceIds);
  return issues.filter(issue => allowed.has(issue.sourceDeviceId) && allowed.has(issue.targetDeviceId));
}

export function selectRunsToPrune(runs: Array<{ id: string; createdAt: Date }>, now: Date, maxAgeDays = RUN_RETENTION_DAYS, keep = RUN_RETENTION_COUNT): string[] {
  const cutoff = now.getTime() - maxAgeDays * 24 * 60 * 60 * 1000;
  const newestFirst = [...runs].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  return newestFirst.filter((run, index) => index >= keep || run.createdAt.getTime() < cutoff).map(run => run.id);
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

export function summarizeRun(run: RunRow, allowedDeviceIds: string[] | null) {
  const conflicts = filterIssuesByScope(run.conflicts, allowedDeviceIds);
  const unmatched = filterIssuesByScope(run.unmatched, allowedDeviceIds);
  return {
    summary: { id: run.id, trigger: run.trigger, userId: run.userId, edges: run.edges, created: run.created, removed: run.removed, conflictCount: conflicts.length, unmatchedCount: unmatched.length, createdAt: run.createdAt },
    conflicts,
    unmatched,
  };
}
