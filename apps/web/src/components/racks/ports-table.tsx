"use client";

import { useState } from "react";
import Alert from "@cloudscape-design/components/alert";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import FormField from "@cloudscape-design/components/form-field";
import Header from "@cloudscape-design/components/header";
import Input from "@cloudscape-design/components/input";
import Modal from "@cloudscape-design/components/modal";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import Badge from "@cloudscape-design/components/badge";
import Link from "@cloudscape-design/components/link";
import { useApi } from "@/hooks/use-api";
import { useI18n } from "@/lib/i18n";
import { translateApiMessage } from "@/lib/api-error-message";
import { apiGet, apiPost, apiDelete } from "@/lib/api";
import { unitLabelRange } from "@/lib/rack-layout";
import type { CableTrace, DevicePortRow, PortDetail } from "@/lib/types";
import { PortPicker } from "./port-picker";
import { CableSourceBadge } from "./cable-source-badge";

export function portEndpointText(port: PortDetail, t: (key: string) => string) {
  const owner = port.deviceName ?? port.unitLabel ?? t("Patch panel");
  const side = port.side ? ` (${t(port.side === "front" ? "Front" : "Rear")})` : "";
  const place = port.rackName && port.startUnit ? ` · ${port.rackName} ${unitLabelRange(port.startUnit, port.heightUnits ?? 1)}` : "";
  return `${owner} · ${port.name}${side}${place}`;
}

interface PortsTableProps {
  deviceId?: string;
  rackUnitId?: string;
  canEdit: boolean;
  actions?: React.ReactNode;
  onChanged?: () => void;
}

export function PortsTable({ deviceId, rackUnitId, canEdit, actions, onChanged }: PortsTableProps) {
  const { t } = useI18n();
  const path = deviceId ? `/api/cables/ports?deviceId=${deviceId}` : rackUnitId ? `/api/cables/ports?rackUnitId=${rackUnitId}` : null;
  const { data, loading, error, refetch } = useApi<{ data: DevicePortRow[] }>(path);
  const [connecting, setConnecting] = useState<DevicePortRow | null>(null);
  const [peerPortId, setPeerPortId] = useState<string | null>(null);
  const [cableType, setCableType] = useState("");
  const [color, setColor] = useState("");
  const [labelId, setLabelId] = useState("");
  const [length, setLength] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [peerError, setPeerError] = useState("");
  const [trace, setTrace] = useState<{ port: DevicePortRow; result: CableTrace | null; error: string } | null>(null);

  const changed = async () => { await refetch(); onChanged?.(); };
  const openConnect = (port: DevicePortRow) => { setConnecting(port); setPeerPortId(null); setCableType(""); setColor(""); setLabelId(""); setLength(""); setFormError(""); setPeerError(""); };
  const connect = async () => {
    if (!connecting) return;
    if (!peerPortId) { setPeerError(t("Choose the port at the other end.")); return; }
    const lengthMeters = length.trim() ? Number(length) : null;
    if (lengthMeters !== null && (!Number.isFinite(lengthMeters) || lengthMeters <= 0)) { setFormError(t("Length must be a positive number of meters.")); return; }
    setBusy(true); setFormError(""); setPeerError("");
    try {
      await apiPost("/api/cables", { portAId: connecting.id, portBId: peerPortId, cableType: cableType.trim() || null, color: color.trim() || null, labelId: labelId.trim() || null, lengthMeters });
      setConnecting(null); await changed();
    } catch (err) { setFormError(err instanceof Error ? translateApiMessage(err.message, t) : t("Save failed")); }
    finally { setBusy(false); }
  };
  const act = async (port: DevicePortRow, action: "disconnect" | "approve" | "reject") => {
    if (!port.cable) return;
    setBusy(true);
    try {
      if (action === "disconnect") await apiDelete(`/api/cables/${port.cable.id}`); else await apiPost(`/api/cables/${port.cable.id}/${action}`);
      await changed();
    } catch (err) { setFormError(err instanceof Error ? translateApiMessage(err.message, t) : t("Save failed")); }
    finally { setBusy(false); }
  };
  const openTrace = async (port: DevicePortRow) => {
    setTrace({ port, result: null, error: "" });
    try { const result = await apiGet<CableTrace>(`/api/cables/trace/${port.id}`); setTrace({ port, result, error: "" }); }
    catch (err) { setTrace({ port, result: null, error: err instanceof Error ? translateApiMessage(err.message, t) : t("Request failed") }); }
  };

  return (
    <SpaceBetween size="s">
      {(error || (formError && !connecting)) && <Alert type="error">{error ?? formError}</Alert>}
      <Table
        loading={loading}
        wrapLines
        items={data?.data ?? []}
        header={<Header variant="h2" counter={`(${data?.data.length ?? 0})`} actions={actions}>{t("Ports")}</Header>}
        empty={<Box textAlign="center" padding="l">{t("No ports registered")}</Box>}
        columnDefinitions={[
          { id: "name", header: t("Port"), cell: port => <>{port.name}{port.side ? ` (${t(port.side === "front" ? "Front" : "Rear")})` : ""}{port.label ? <Box variant="small" color="text-body-secondary">{port.label}</Box> : null}</> },
          { id: "type", header: t("common.type"), cell: port => port.portType },
          {
            id: "peer", header: t("Connected to"), cell: port => {
              if (port.peerRestricted) return <Box color="text-status-inactive">{t("Restricted")}</Box>;
              return port.peer ? portEndpointText(port.peer, t) : "—";
            },
          },
          {
            id: "cable", header: t("Cable"), cell: port => {
              if (!port.cable) return "—";
              const details = [port.cable.cableType, port.cable.color, port.cable.labelId, port.cable.lengthMeters ? `${port.cable.lengthMeters} m` : null].filter(Boolean).join(" · ");
              return <SpaceBetween direction="horizontal" size="xs">{port.cable.status === "suggested" ? <SpaceBetween direction="horizontal" size="xxs"><Badge color="blue">{t("Suggested")}</Badge>{port.cable.source === "lldp_inferred" && <CableSourceBadge source={port.cable.source} />}</SpaceBetween> : <StatusIndicator type="success">{t("Connected")}</StatusIndicator>}{details && <span>{details}</span>}</SpaceBetween>;
            },
          },
          {
            id: "actions", header: t("common.actions"), cell: port => (
              <SpaceBetween direction="horizontal" size="s">
                {port.cable?.status === "confirmed" && <Link onFollow={() => void openTrace(port)}>{t("Trace path")}</Link>}
                {canEdit && port.cable?.status === "suggested" && <Button variant="inline-link" disabled={busy} onClick={() => void act(port, "approve")}>{t("Approve")}</Button>}
                {canEdit && port.cable?.status === "suggested" && <Button variant="inline-link" disabled={busy} onClick={() => void act(port, "reject")}>{t("Reject")}</Button>}
                {canEdit && port.cable?.status === "confirmed" && <Button variant="inline-link" disabled={busy} onClick={() => void act(port, "disconnect")}>{t("Disconnect")}</Button>}
                {canEdit && port.cable?.status !== "confirmed" && <Button variant="inline-link" onClick={() => openConnect(port)}>{t("Connect")}</Button>}
              </SpaceBetween>
            ),
          },
        ]}
      />
      <Modal
        visible={!!connecting}
        onDismiss={() => setConnecting(null)}
        header={t("Connect port")}
        footer={<SpaceBetween direction="horizontal" size="xs"><Button variant="link" disabled={busy} onClick={() => setConnecting(null)}>{t("common.cancel")}</Button><Button variant="primary" loading={busy} onClick={connect}>{t("Connect")}</Button></SpaceBetween>}
      >
        {connecting && <SpaceBetween size="m">
          {formError && <Alert type="error">{formError}</Alert>}
          <Box><Box variant="awsui-key-label">{t("This port")}</Box>{connecting.name}</Box>
          <PortPicker value={peerPortId} onChange={id => { setPeerError(""); setPeerPortId(id); }} excludePortId={connecting.id} excludeDeviceId={connecting.deviceId ?? deviceId} errorText={peerError} label={t("Other end")} />
          <FormField label={t("Cable type")} constraintText={t("Optional")}><Input value={cableType} placeholder="Cat6, OM4, DAC…" onChange={({ detail }) => setCableType(detail.value)} /></FormField>
          <FormField label={t("Color")} constraintText={t("Optional")}><Input value={color} onChange={({ detail }) => setColor(detail.value)} /></FormField>
          <FormField label={t("Label ID")} constraintText={t("Optional")}><Input value={labelId} onChange={({ detail }) => setLabelId(detail.value)} /></FormField>
          <FormField label={t("Length (m)")} constraintText={t("Optional")}><Input inputMode="decimal" value={length} onChange={({ detail }) => setLength(detail.value)} /></FormField>
        </SpaceBetween>}
      </Modal>
      <Modal visible={!!trace} onDismiss={() => setTrace(null)} header={t("Cable path")} footer={<Box float="right"><Button variant="primary" onClick={() => setTrace(null)}>{t("Close")}</Button></Box>}>
        {trace && (trace.error ? <Alert type="error">{trace.error}</Alert> : !trace.result ? <StatusIndicator type="loading">{t("Loading")}</StatusIndicator> : (
          <SpaceBetween size="s">
            {!trace.result.complete && <Alert type="warning">{t("The path ends before reaching a device. A cable may be missing on the far side of a patch panel.")}</Alert>}
            <ol style={{ margin: 0, paddingLeft: 20 }}>
              {trace.result.hops.map((hop, index) => (
                <li key={`${hop.portId}-${index}`}>
                  {hop.restricted || !hop.port ? t("Restricted") : portEndpointText(hop.port, t)}
                  {hop.via === "patch_panel" && <div><Box variant="small" color="text-body-secondary">{t("Through patch panel")}</Box></div>}
                </li>
              ))}
            </ol>
          </SpaceBetween>
        ))}
      </Modal>
    </SpaceBetween>
  );
}
