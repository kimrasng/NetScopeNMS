import type { SuggestionRunIssue } from "./types";

const REASON_LABELS: Record<string, string> = {
  port_in_use: "The port is already connected by a confirmed cable.",
  port_not_found: "The port is not registered on the device.",
  inferred_port_unresolved: "The local port was inferred from its port number and does not match a registered port.",
  same_port: "Both ends resolve to the same port.",
  local_port_unknown: "The device did not report which local port this link uses.",
};

export function reasonLabelKey(reason: string): string {
  return REASON_LABELS[reason] ?? "Unknown reason";
}

export function canImportPorts(reason: string): boolean {
  return reason === "port_not_found" || reason === "inferred_port_unresolved";
}

function end(device: string | null, port: string | null) {
  return [device ?? "—", port ?? "—"].join(" · ");
}

export function lldpSeesText(issue: SuggestionRunIssue): string {
  return `${end(issue.sourceDeviceName, issue.localPort)} ↔ ${end(issue.targetDeviceName, issue.remotePort)}`;
}

export function isInferredSource(source: string): boolean {
  return source === "lldp_inferred";
}

export function formatCount(value: number | null | undefined): string {
  return value == null ? "—" : String(value);
}

export function isPeerRestricted(issue: Pick<SuggestionRunIssue, "conflictingPeer" | "conflictingPeerRestricted">): boolean {
  return issue.conflictingPeerRestricted === true || issue.conflictingPeer == null;
}

export function verificationTitleKey(showingLatest: boolean): string {
  return showingLatest ? "Latest verification" : "Verification run";
}

export function isShowingLatest(selectedId: string | null, latestId: string | null | undefined): boolean {
  return !selectedId || selectedId === latestId;
}
