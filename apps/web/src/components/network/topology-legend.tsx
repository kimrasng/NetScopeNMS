"use client";
import Box from "@cloudscape-design/components/box";
import SpaceBetween from "@cloudscape-design/components/space-between";
import { colorTextBodyDefault } from "@cloudscape-design/design-tokens";
import { useI18n } from "@/lib/i18n";
import type { TopologyLayer } from "@/lib/topology-physical";

interface TopologyLegendProps {
  layer: TopologyLayer;
  physicalColor: string;
}

function LineSample({ color, dashed }: { color: string; dashed: boolean }) {
  return <svg width="36" height="10" aria-hidden="true"><line x1="0" y1="5" x2="36" y2="5" stroke={color} strokeWidth="2" strokeDasharray={dashed ? "6 4" : undefined} /></svg>;
}

export function TopologyLegend({ layer, physicalColor }: TopologyLegendProps) {
  const { t } = useI18n();
  return <SpaceBetween direction="horizontal" size="l">
    {layer !== "physical" && <SpaceBetween direction="horizontal" size="xs"><LineSample color={colorTextBodyDefault} dashed={false} /><Box variant="small">{t("Logical link (discovered or manual)")}</Box></SpaceBetween>}
    {layer !== "logical" && <SpaceBetween direction="horizontal" size="xs"><LineSample color={physicalColor} dashed /><Box variant="small">{t("Physical cabling (confirmed cables, patch panels collapsed)")}</Box></SpaceBetween>}
  </SpaceBetween>;
}
