import type { CSSProperties } from "react";
import type { Edge } from "@xyflow/react";
import type { PhysicalLink, TopologyPlacement } from "./types";
import { rackLocationText, unitLabelRange } from "./rack-layout";

export type TopologyLayer = "logical" | "physical" | "both";

export interface LogicalLinkInput {
  id: string;
  sourceDeviceId: string;
  targetDeviceId: string;
  sourcePort: string;
  discoveryMethod: string;
}

export interface EdgeStyles {
  physical: CSSProperties;
  physicalLabel: CSSProperties;
}

export function physicalLinkLabel(link: Pick<PhysicalLink, "sourcePort" | "targetPort" | "viaPanels">, viaWord: string) {
  const ports = `${link.sourcePort || "?"} ↔ ${link.targetPort || "?"}`;
  return link.viaPanels.length ? `${ports} · ${viaWord} ${link.viaPanels.join(", ")}` : ports;
}

export function placementLine(placement: Pick<TopologyPlacement, "rackName" | "startUnit" | "heightUnits">) {
  return `${placement.rackName} · ${unitLabelRange(placement.startUnit, placement.heightUnits)}`;
}

export function placementTooltip(placement: TopologyPlacement) {
  return rackLocationText(placement);
}

export function indexPlacements(placements: TopologyPlacement[] | undefined) {
  return new Map((placements ?? []).map(placement => [placement.deviceId, placement]));
}

export function layerLinkPairs(layer: TopologyLayer, logical: LogicalLinkInput[], physical: PhysicalLink[]) {
  const pairs: Array<[string, string]> = [];
  if (layer !== "physical") for (const edge of logical) pairs.push([edge.sourceDeviceId, edge.targetDeviceId]);
  if (layer !== "logical") for (const link of physical) pairs.push([link.sourceDeviceId, link.targetDeviceId]);
  return pairs;
}

export interface BuildEdgesOptions {
  layer: TopologyLayer;
  logical: LogicalLinkInput[];
  physical: PhysicalLink[];
  visibleIds: ReadonlySet<string>;
  deviceName: (id: string) => string | undefined;
  logicalLabel: (edge: LogicalLinkInput) => string;
  viaWord: string;
  styles: EdgeStyles;
}

export function buildFlowEdges(options: BuildEdgesOptions): Edge[] {
  const { layer, logical, physical, visibleIds, deviceName, logicalLabel, viaWord, styles } = options;
  const isVisible = (source: string, target: string) => visibleIds.has(source) && visibleIds.has(target);
  const edges: Edge[] = [];

  if (layer !== "physical") {
    for (const edge of logical) {
      if (!isVisible(edge.sourceDeviceId, edge.targetDeviceId)) continue;
      edges.push({ id: edge.id, source: edge.sourceDeviceId, target: edge.targetDeviceId, ariaLabel: `${deviceName(edge.sourceDeviceId)} → ${deviceName(edge.targetDeviceId)}`, label: logicalLabel(edge) });
    }
  }
  if (layer !== "logical") {
    for (const link of physical) {
      if (!isVisible(link.sourceDeviceId, link.targetDeviceId)) continue;
      edges.push({
        id: `physical:${link.id}`,
        source: link.sourceDeviceId,
        target: link.targetDeviceId,
        type: layer === "both" ? "smoothstep" : "default",
        ariaLabel: `${deviceName(link.sourceDeviceId)} ⇄ ${deviceName(link.targetDeviceId)}`,
        label: physicalLinkLabel(link, viaWord),
        style: styles.physical,
        labelStyle: styles.physicalLabel,
      });
    }
  }
  return edges;
}
