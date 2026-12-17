import type { SuggestionRunIssue } from "./types";

const REASON_LABELS: Record<string, string> = {
  port_in_use: "The port is already connected by a confirmed cable.",
  port_not_found: "The port is not registered on the device.",
  inferred_port_unresolved: "The local port was inferred from its port number and does not match a registered port.",
  same_port: "Both ends resolve to the same port.",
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
