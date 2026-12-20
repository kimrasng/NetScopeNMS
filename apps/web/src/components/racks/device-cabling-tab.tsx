"use client";

import { useState } from "react";
import Link from "next/link";
import Alert from "@cloudscape-design/components/alert";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import Container from "@cloudscape-design/components/container";
import Header from "@cloudscape-design/components/header";
import SpaceBetween from "@cloudscape-design/components/space-between";
import { useApi } from "@/hooks/use-api";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";
import { canManageRacks } from "@/lib/permissions";
import { apiPost } from "@/lib/api";
import { rackLocationText } from "@/lib/rack-layout";
import type { DevicePlacement } from "@/lib/types";
import { PortsTable } from "./ports-table";

export function DeviceRackLocation({ deviceId }: { deviceId: string }) {
  const { t } = useI18n();
  const { data, loading } = useApi<{ data: DevicePlacement | null }>(`/api/racks/by-device/${deviceId}`);
  if (loading && !data) return <>…</>;
  const placement = data?.data;
  if (!placement) return <>{t("Not placed in a rack")}</>;
  const slot = placement.slot && placement.slot !== "full" ? ` · ${t(`rackSlot.${placement.slot}`)}` : "";
  return <Link href={`/racks/${placement.rackId}`}>{rackLocationText(placement)}{slot}</Link>;
}

export function DeviceCablingTab({ deviceId }: { deviceId: string }) {
  const { t } = useI18n();
  const { user } = useAuth();
  const manage = canManageRacks(user);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: "error" | "success"; text: string } | null>(null);
  const [revision, setRevision] = useState(0);
  const sync = async () => {
    setBusy(true); setMessage(null);
    try { const result = await apiPost<{ created: number }>(`/api/cables/devices/${deviceId}/ports/sync-interfaces`); setMessage({ type: "success", text: `${t("Ports created from interfaces:")} ${result.created}` }); setRevision(value => value + 1); }
    catch (err) { setMessage({ type: "error", text: err instanceof Error ? err.message : t("Save failed") }); }
    finally { setBusy(false); }
  };
  return (
    <SpaceBetween size="l">
      <Container header={<Header variant="h2">{t("Rack location")}</Header>}><Box><DeviceRackLocation deviceId={deviceId} /></Box></Container>
      {message && <Alert type={message.type} dismissible onDismiss={() => setMessage(null)}>{message.text}</Alert>}
      <PortsTable key={revision} deviceId={deviceId} canEdit={manage} actions={manage && <Button loading={busy} onClick={() => void sync()}>{t("Import interfaces as ports")}</Button>} />
    </SpaceBetween>
  );
}
