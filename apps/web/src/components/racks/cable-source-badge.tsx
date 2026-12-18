"use client";

import Badge from "@cloudscape-design/components/badge";
import Popover from "@cloudscape-design/components/popover";
import { useI18n } from "@/lib/i18n";
import { isInferredSource } from "@/lib/suggestion-runs";
import type { Cable } from "@/lib/types";

export function CableSourceBadge({ source }: { source: Cable["source"] }) {
  const { t } = useI18n();
  if (isInferredSource(source)) {
    return <Popover triggerType="custom" size="small" dismissButton={false} content={t("Inferred from the port number. Check before approving.")}><Badge color="severity-medium">{t("LLDP (inferred)")}</Badge></Popover>;
  }
  return source === "lldp" ? <Badge color="blue">LLDP</Badge> : <>{t("Entered manually")}</>;
}
