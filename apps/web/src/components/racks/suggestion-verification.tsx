"use client";

import { useState } from "react";
import Alert from "@cloudscape-design/components/alert";
import Badge from "@cloudscape-design/components/badge";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ColumnLayout from "@cloudscape-design/components/column-layout";
import Container from "@cloudscape-design/components/container";
import FormField from "@cloudscape-design/components/form-field";
import Header from "@cloudscape-design/components/header";
import Select from "@cloudscape-design/components/select";
import SpaceBetween from "@cloudscape-design/components/space-between";
import Table from "@cloudscape-design/components/table";
import { useApi } from "@/hooks/use-api";
import { apiPost } from "@/lib/api";
import { formatDateTime } from "@/lib/date-format";
import { useI18n } from "@/lib/i18n";
import { canImportPorts, confirmedCableText, formatCount, isPeerRestricted, isShowingLatest, lldpSeesText, reasonLabelKey, unmatchedReasonKey, verificationTitleKey } from "@/lib/suggestion-runs";
import type { PaginatedResponse, SuggestionResult, SuggestionRun, SuggestionRunDetail, SuggestionRunIssue } from "@/lib/types";

interface SuggestionVerificationProps {
  manage: boolean;
  selectedId: string | null;
  onSelectedChange: (id: string | null) => void;
  onChanged: () => void;
}

function Stat({ label, value, compact = false }: { label: string; value: React.ReactNode; compact?: boolean }) {
  return <div><Box variant="awsui-key-label">{label}</Box>{compact ? <Box variant="p" fontWeight="bold">{value}</Box> : <Box variant="awsui-value-large">{value}</Box>}</div>;
}

export function SuggestionVerification({ manage, selectedId, onSelectedChange, onChanged }: SuggestionVerificationProps) {
  const { t } = useI18n();
  const [imported, setImported] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const [rerunError, setRerunError] = useState("");
  const [importing, setImporting] = useState<string | null>(null);
  const [importError, setImportError] = useState("");
  const latest = useApi<{ data: SuggestionRunDetail | null }>("/api/cables/suggestion-runs/latest");
  const runs = useApi<PaginatedResponse<SuggestionRun>>("/api/cables/suggestion-runs", { limit: 20 });
  const picked = useApi<SuggestionRunDetail>(selectedId ? `/api/cables/suggestion-runs/${selectedId}` : null);

  const run = selectedId ? picked.data : latest.data?.data ?? null;
  const loading = selectedId ? picked.loading : latest.loading;
  const error = selectedId ? picked.error : latest.error;
  const triggerText = (value: SuggestionRun["trigger"]) => t(value === "manual" ? "Manual" : "Automatic");
  const runLabel = (item: SuggestionRun) => `${formatDateTime(new Date(item.createdAt))} · ${triggerText(item.trigger)}`;
  const options = (runs.data?.data ?? []).map(item => ({ value: item.id, label: runLabel(item) }));
  const activeId = run?.id ?? null;
  const selectedOption = options.find(option => option.value === activeId) ?? (run ? { value: run.id, label: runLabel(run) } : null);

  const showingLatest = isShowingLatest(selectedId, latest.data?.data?.id);

  const rerun = async () => {
    setRerunning(true); setRerunError("");
    try {
      const next = await apiPost<SuggestionResult>("/api/cables/suggestions/generate");
      onSelectedChange(next.runId);
      setImported(false);
      await Promise.all([latest.refetch(), runs.refetch()]);
      onChanged();
    } catch (err) { setRerunError(err instanceof Error ? err.message : t("Request failed")); }
    finally { setRerunning(false); }
  };

  const importPorts = async (issue: SuggestionRunIssue) => {
    setImporting(issue.edgeId); setImportError("");
    const deviceIds = issue.reason === "inferred_port_unresolved" ? [issue.sourceDeviceId] : [...new Set([issue.sourceDeviceId, issue.targetDeviceId])];
    try {
      for (const deviceId of deviceIds) await apiPost(`/api/cables/devices/${deviceId}/ports/sync-interfaces`);
      setImported(true);
      onChanged();
    } catch (err) { setImportError(err instanceof Error ? err.message : t("Request failed")); }
    finally { setImporting(null); }
  };

  if (!loading && !error && !run) {
    return <Container><Box textAlign="center" padding="l" color="text-status-inactive">{t("No verification runs yet. Run \"Generate suggestions from LLDP\" to check LLDP links.")}</Box></Container>;
  }

  return (
    <SpaceBetween size="m">
      {(error || importError) && <Alert type="error">{error ?? importError}</Alert>}
      {rerunError && <Alert type="error" dismissible onDismiss={() => setRerunError("")}>{rerunError}</Alert>}
      {imported && <Alert type="success" dismissible onDismiss={() => setImported(false)} action={manage ? <Button loading={rerunning} onClick={() => void rerun()}>{t("Run verification again")}</Button> : undefined}>{t("Ports were imported. This list still shows the stored run, so run verification again to see the updated result.")}</Alert>}
      <Container header={<Header variant="h2" description={showingLatest || !run ? undefined : formatDateTime(new Date(run.createdAt))}>{t(verificationTitleKey(showingLatest))}</Header>}>
        <SpaceBetween size="m">
          <FormField label={t("Run")}>
            <Select selectedOption={selectedOption} options={options} loadingText={t("Loading...")} statusType={runs.loading ? "loading" : "finished"} placeholder={t("Choose a run")} onChange={({ detail }) => onSelectedChange(detail.selectedOption.value ?? null)} />
          </FormField>
          {run && <ColumnLayout columns={4} minColumnWidth={150} variant="text-grid">
            <Stat compact label={t("Run time")} value={formatDateTime(new Date(run.createdAt))} />
            <Stat compact label={t("Trigger")} value={triggerText(run.trigger)} />
            <Stat label={t("LLDP links checked:")} value={formatCount(run.edges)} />
            <Stat label={t("New suggestions:")} value={formatCount(run.created)} />
            <Stat label={t("Removed suggestions:")} value={formatCount(run.removed)} />
            <Stat label={t("Conflicts")} value={run.conflictCount} />
            <Stat label={t("Unregistered ports")} value={run.unmatchedCount} />
          </ColumnLayout>}
        </SpaceBetween>
      </Container>
      <Table
        wrapLines
        loading={loading}
        items={run?.conflicts ?? []}
        trackBy="edgeId"
        header={<Header variant="h2" counter={`(${run?.conflicts.length ?? 0})`} description={t("LLDP reports a link that disagrees with a confirmed cable.")}>{t("Conflicts")}</Header>}
        empty={<Box textAlign="center" padding="l">{t("No conflicts")}</Box>}
        columnDefinitions={[
          { id: "lldp", header: t("LLDP sees"), cell: issue => <SpaceBetween direction="horizontal" size="xs"><span>{lldpSeesText(issue)}</span>{issue.inferred && <Badge color="severity-medium">{t("Inferred")}</Badge>}</SpaceBetween> },
          { id: "cable", header: t("Confirmed cable"), cell: issue => isPeerRestricted(issue) ? <Box color="text-status-inactive">{t("Restricted")}</Box> : confirmedCableText(issue, t("via")) },
          { id: "reason", header: t("Reason"), minWidth: 280, cell: issue => t(reasonLabelKey(issue.reason)) },
        ]}
      />
      <Table
        wrapLines
        loading={loading}
        items={run?.unmatched ?? []}
        trackBy="edgeId"
        header={<Header variant="h2" counter={`(${run?.unmatched.length ?? 0})`} description={t("Import device interfaces as ports so LLDP links can be matched.")}>{t("Unregistered ports")}</Header>}
        empty={<Box textAlign="center" padding="l">{t("All LLDP ports are registered")}</Box>}
        columnDefinitions={[
          { id: "device", header: t("Device"), cell: issue => `${issue.sourceDeviceName ?? "—"} ↔ ${issue.targetDeviceName ?? "—"}` },
          { id: "port", header: t("Port"), cell: issue => <SpaceBetween direction="horizontal" size="xs"><span>{`${issue.localPort ?? "—"} ↔ ${issue.remotePort ?? "—"}`}</span>{issue.inferred && <Badge color="severity-medium">{t("Inferred")}</Badge>}</SpaceBetween> },
          { id: "reason", header: t("Reason"), minWidth: 280, cell: issue => t(unmatchedReasonKey(issue)) },
          { id: "actions", header: t("common.actions"), cell: issue => manage && canImportPorts(issue.reason) ? <Button variant="inline-link" loading={importing === issue.edgeId} disabled={importing !== null} onClick={() => void importPorts(issue)}>{t("Import interfaces as ports")}</Button> : "—" },
        ]}
      />
    </SpaceBetween>
  );
}
