"use client";
import { useState } from "react";
import ContentLayout from "@cloudscape-design/components/content-layout";
import Header from "@cloudscape-design/components/header";
import SpaceBetween from "@cloudscape-design/components/space-between";
import Tabs from "@cloudscape-design/components/tabs";
import Table from "@cloudscape-design/components/table";
import Button from "@cloudscape-design/components/button";
import Alert from "@cloudscape-design/components/alert";
import Box from "@cloudscape-design/components/box";
import Modal from "@cloudscape-design/components/modal";
import Input from "@cloudscape-design/components/input";
import FormField from "@cloudscape-design/components/form-field";
import Pagination from "@cloudscape-design/components/pagination";
import { PortPicker } from "@/components/racks/port-picker";
import { portEndpointText } from "@/components/racks/ports-table";
import { CableSourceBadge } from "@/components/racks/cable-source-badge";
import { SuggestionVerification } from "@/components/racks/suggestion-verification";
import { useApi } from "@/hooks/use-api";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";
import { canManageRacks } from "@/lib/permissions";
import { apiDelete, apiPost } from "@/lib/api";
import type { Cable, PaginatedResponse, SuggestionResult } from "@/lib/types";

function CableTable({ status, manage, onChanged }: { status: "confirmed" | "suggested"; manage: boolean; onChanged: () => void }) {
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const { data, loading, error, refetch } = useApi<PaginatedResponse<Cable>>("/api/cables", { status, page, limit: 25 });
  const [selected, setSelected] = useState<Cable[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const run = async (cables: Cable[], action: "approve" | "reject" | "disconnect") => {
    setBusy(true); setMessage("");
    const failures: string[] = [];
    for (const cable of cables) {
      try { if (action === "disconnect") await apiDelete(`/api/cables/${cable.id}`); else await apiPost(`/api/cables/${cable.id}/${action}`); }
      catch (err) { failures.push(err instanceof Error ? err.message : t("Save failed")); }
    }
    setSelected([]); setBusy(false);
    if (failures.length > 0) setMessage(`${failures.length} / ${cables.length} ${t("failed")}: ${failures[0]}`);
    await refetch(); onChanged();
  };
  const end = (cable: Cable, side: "portA" | "portB") => { const port = cable[side]; return port ? portEndpointText(port, t) : t("Restricted"); };
  return (
    <SpaceBetween size="s">
      {(error || message) && <Alert type="error">{error ?? message}</Alert>}
      <Table
        loading={loading}
        items={data?.data ?? []}
        trackBy="id"
        selectionType={manage ? "multi" : undefined}
        selectedItems={selected}
        onSelectionChange={({ detail }) => setSelected(detail.selectedItems)}
        header={<Header variant="h2" counter={`(${data?.pagination.total ?? 0})`} actions={manage && (status === "suggested"
          ? <SpaceBetween direction="horizontal" size="xs"><Button disabled={selected.length === 0 || busy} onClick={() => void run(selected, "reject")}>{t("Reject")}</Button><Button variant="primary" disabled={selected.length === 0 || busy} onClick={() => void run(selected, "approve")}>{t("Approve")}</Button></SpaceBetween>
          : <Button disabled={selected.length === 0 || busy} onClick={() => void run(selected, "disconnect")}>{t("Disconnect")}</Button>)}>{t(status === "suggested" ? "Suggested connections" : "Connections")}</Header>}
        pagination={<Pagination currentPageIndex={page} pagesCount={Math.max(1, data?.pagination.totalPages ?? 1)} onChange={({ detail }) => setPage(detail.currentPageIndex)} />}
        empty={<Box textAlign="center" padding="l">{t(status === "suggested" ? "No suggestions. Generate suggestions from LLDP discovery." : "No cables recorded")}</Box>}
        columnDefinitions={[
          { id: "a", header: t("End A"), cell: cable => end(cable, "portA") },
          { id: "b", header: t("End B"), cell: cable => end(cable, "portB") },
          { id: "type", header: t("Cable"), cell: cable => [cable.cableType, cable.color, cable.labelId, cable.lengthMeters ? `${cable.lengthMeters} m` : null].filter(Boolean).join(" · ") || "—" },
          { id: "source", header: t("Origin"), cell: cable => <CableSourceBadge source={cable.source} /> },
        ]}
      />
    </SpaceBetween>
  );
}

export default function CablesPage() {
  const { t } = useI18n();
  const { user } = useAuth();
  const manage = canManageRacks(user);
  const [revision, setRevision] = useState(0);
  const [activeTab, setActiveTab] = useState("connections");
  const [generating, setGenerating] = useState(false);
  const [result, setResult] = useState<SuggestionResult | null>(null);
  const [focusRunId, setFocusRunId] = useState<string | null>(null);
  const [verificationKey, setVerificationKey] = useState(0);
  const [resultError, setResultError] = useState("");
  const [adding, setAdding] = useState(false);
  const [portA, setPortA] = useState<string | null>(null);
  const [portB, setPortB] = useState<string | null>(null);
  const [cableType, setCableType] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [errors, setErrors] = useState<{ a?: string; b?: string }>({});
  const showRun = (id: string | null) => {
    setFocusRunId(id);
    setResult(current => (current && id !== null && id !== current.runId ? null : current));
  };
  const bump = () => setRevision(value => value + 1);

  const generate = async () => {
    setGenerating(true); setResultError(""); setResult(null);
    try { const next = await apiPost<SuggestionResult>("/api/cables/suggestions/generate"); setResult(next); setFocusRunId(null); setVerificationKey(value => value + 1); setActiveTab("suggestions"); bump(); }
    catch (err) { setResultError(err instanceof Error ? err.message : t("Request failed")); }
    finally { setGenerating(false); }
  };
  const openAdd = () => { setPortA(null); setPortB(null); setCableType(""); setFormError(""); setErrors({}); setAdding(true); };
  const create = async () => {
    const next: { a?: string; b?: string } = {};
    if (!portA) next.a = t("Choose a port.");
    if (!portB) next.b = t("Choose a port.");
    setErrors(next);
    if (!portA || !portB) return;
    setBusy(true); setFormError("");
    try { await apiPost("/api/cables", { portAId: portA, portBId: portB, cableType: cableType.trim() || null }); setAdding(false); setActiveTab("connections"); bump(); }
    catch (err) { setFormError(err instanceof Error ? err.message : t("Save failed")); }
    finally { setBusy(false); }
  };

  return <ContentLayout header={<Header variant="h1" description={t("Physical connections between devices and patch panels.")} actions={manage && <SpaceBetween direction="horizontal" size="xs"><Button loading={generating} onClick={() => void generate()}>{t("Generate suggestions from LLDP")}</Button><Button variant="primary" onClick={openAdd}>{t("Add cable")}</Button></SpaceBetween>}>{t("Cables")}</Header>}><SpaceBetween size="m">
    {resultError && <Alert type="error">{resultError}</Alert>}
    {result && <Alert type={result.created > 0 ? "success" : "info"} dismissible onDismiss={() => setResult(null)} action={<Button onClick={() => { setFocusRunId(result.runId); setActiveTab("verification"); }}>{t("View details")}</Button>}>
      <SpaceBetween size="xxs">
        <span>{[
          `${t("LLDP links checked:")} ${result.edges}`,
          `${t("New suggestions:")} ${result.created}`,
          result.removed > 0 ? `${t("Removed suggestions:")} ${result.removed}` : null,
          result.unmatched.length > 0 ? `${t("Ports not registered:")} ${result.unmatched.length}` : null,
          result.conflicts.length > 0 ? `${t("Conflicts with confirmed cables:")} ${result.conflicts.length}` : null,
        ].filter(Boolean).join(" · ")}</span>
        {result.unmatched.length > 0 && <Box variant="small" display="block">{t("Import device interfaces as ports so LLDP links can be matched.")}</Box>}
      </SpaceBetween>
    </Alert>}
    <Tabs activeTabId={activeTab} onChange={({ detail }) => setActiveTab(detail.activeTabId)} tabs={[
      { id: "connections", label: t("Connections"), content: <CableTable key={`c-${revision}`} status="confirmed" manage={manage} onChanged={bump} /> },
      { id: "suggestions", label: t("Suggestions"), content: <CableTable key={`s-${revision}`} status="suggested" manage={manage} onChanged={bump} /> },
      { id: "verification", label: t("Verification"), content: <SuggestionVerification key={`v-${verificationKey}`} manage={manage} selectedId={focusRunId} onSelectedChange={showRun} onChanged={bump} /> },
    ]} />
    <Modal visible={adding} onDismiss={() => setAdding(false)} header={t("Add cable")} footer={<SpaceBetween direction="horizontal" size="xs"><Button variant="link" disabled={busy} onClick={() => setAdding(false)}>{t("common.cancel")}</Button><Button variant="primary" loading={busy} onClick={create}>{t("Add cable")}</Button></SpaceBetween>}>
      <SpaceBetween size="m">
        {formError && <Alert type="error">{formError}</Alert>}
        <PortPicker label={t("End A")} value={portA} onChange={id => { setErrors(prev => ({ ...prev, a: undefined })); setPortA(id); }} excludePortId={portB ?? undefined} errorText={errors.a} />
        <PortPicker label={t("End B")} value={portB} onChange={id => { setErrors(prev => ({ ...prev, b: undefined })); setPortB(id); }} excludePortId={portA ?? undefined} errorText={errors.b} />
        <FormField label={t("Cable type")} constraintText={t("Optional")}><Input value={cableType} placeholder="Cat6, OM4, DAC…" onChange={({ detail }) => setCableType(detail.value)} /></FormField>
      </SpaceBetween>
    </Modal>
  </SpaceBetween></ContentLayout>;
}
