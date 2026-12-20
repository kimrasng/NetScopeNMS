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
import Textarea from "@cloudscape-design/components/textarea";
import { PortPicker } from "@/components/racks/port-picker";
import { portEndpointText } from "@/components/racks/ports-table";
import { CableSourceBadge } from "@/components/racks/cable-source-badge";
import { SuggestionVerification } from "@/components/racks/suggestion-verification";
import { useApi } from "@/hooks/use-api";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";
import { canManageRacks } from "@/lib/permissions";
import { apiDelete, apiPost, apiPut } from "@/lib/api";
import type { Cable, PaginatedResponse, SuggestionResult } from "@/lib/types";

interface EditForm { cableType: string; color: string; labelId: string; lengthMeters: string; notes: string }
interface EditChanges { changed: Record<string, unknown>; invalidLength: boolean }
interface CableBatchResult { data: Cable[] }
interface Notice { kind: "success" | "error"; text: string }
const EDIT_KEYS = ["cableType", "color", "labelId", "lengthMeters", "notes"] as const;

function CableTable({ status, manage, onChanged, onNotice }: { status: "confirmed" | "suggested"; manage: boolean; onChanged: () => void; onNotice: (notice: Notice) => void }) {
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const { data, loading, error, refetch } = useApi<PaginatedResponse<Cable>>("/api/cables", { status, page, limit: 25 });
  const [selected, setSelected] = useState<Cable[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [editing, setEditing] = useState<Cable | null>(null);
  const [editForm, setEditForm] = useState<EditForm>({ cableType: "", color: "", labelId: "", lengthMeters: "", notes: "" });
  const [editError, setEditError] = useState("");
  const [notesOpen, setNotesOpen] = useState(false);
  const [notesText, setNotesText] = useState("");
  const [notesError, setNotesError] = useState("");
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
  const openEdit = (cable: Cable) => {
    setEditForm({
      cableType: cable.cableType ?? "",
      color: cable.color ?? "",
      labelId: cable.labelId ?? "",
      lengthMeters: cable.lengthMeters == null ? "" : String(cable.lengthMeters),
      notes: cable.notes ?? "",
    });
    setEditing(cable); setEditError("");
  };
  // Only the fields the user actually changed are sent, so untouched
  // properties keep their stored values even when the form is left blank.
  const editChanges: EditChanges | null = editing ? (() => {
    const length = editForm.lengthMeters.trim();
    const lengthNumber = length === "" ? null : Number(length);
    if (lengthNumber !== null && (!Number.isFinite(lengthNumber) || lengthNumber <= 0 || lengthNumber > 10000)) return { changed: {}, invalidLength: true };
    const original = { cableType: editing.cableType ?? null, color: editing.color ?? null, labelId: editing.labelId ?? null, lengthMeters: editing.lengthMeters ?? null, notes: editing.notes ?? null };
    const next = { cableType: editForm.cableType.trim() || null, color: editForm.color.trim() || null, labelId: editForm.labelId.trim() || null, lengthMeters: lengthNumber, notes: editForm.notes ? editForm.notes : null };
    const changed: Record<string, unknown> = {};
    for (const key of EDIT_KEYS) if (next[key] !== original[key]) changed[key] = next[key];
    return { changed, invalidLength: false };
  })() : null;
  const hasEditChanges = editChanges !== null && !editChanges.invalidLength && Object.keys(editChanges.changed).length > 0;
  const saveEdit = async () => {
    if (!editing || !editChanges) return;
    if (editChanges.invalidLength) { setEditError(t("Length must be a number between 1 and 10000.")); return; }
    if (Object.keys(editChanges.changed).length === 0) { setEditing(null); return; }
    setBusy(true); setEditError("");
    const id = editing.id;
    try { await apiPut<Cable>(`/api/cables/${id}`, editChanges.changed); setEditing(null); onNotice({ kind: "success", text: t("Cable updated") }); await refetch(); onChanged(); }
    catch (err) { setEditError(err instanceof Error ? err.message : t("Save failed")); }
    finally { setBusy(false); }
  };
  const openNotes = () => { setNotesText(""); setNotesError(""); setNotesOpen(true); };
  const applyNotes = async (notes: string | null) => {
    setBusy(true); setNotesError("");
    try {
      const result = await apiPut<CableBatchResult>("/api/cables/notes/batch", { ids: selected.map(cable => cable.id), notes });
      setNotesOpen(false); setSelected([]); setNotesText("");
      onNotice({ kind: "success", text: `${t("Notes updated:")} ${result.data.length}` });
      await refetch(); onChanged();
    } catch (err) { setNotesError(err instanceof Error ? err.message : t("Save failed")); }
    finally { setBusy(false); }
  };
  const end = (cable: Cable, side: "portA" | "portB") => { const port = cable[side]; return port ? portEndpointText(port, t) : t("Restricted"); };
  return (
    <SpaceBetween size="s">
      {(error || message) && <Alert type="error" dismissible={!error} onDismiss={() => setMessage("")}>{error ?? message}</Alert>}
      <Table
        loading={loading}
        items={data?.data ?? []}
        trackBy="id"
        selectionType={manage ? "multi" : undefined}
        selectedItems={selected}
        onSelectionChange={({ detail }) => setSelected(detail.selectedItems)}
        header={<Header variant="h2" counter={`(${data?.pagination.total ?? 0})`} actions={manage && (status === "suggested"
          ? <SpaceBetween direction="horizontal" size="xs"><Button disabled={selected.length === 0 || busy} onClick={() => void run(selected, "reject")}>{t("Reject")}</Button><Button disabled={selected.length === 0 || busy} onClick={() => openNotes()}>{t("Update notes")}</Button><Button variant="primary" disabled={selected.length === 0 || busy} onClick={() => void run(selected, "approve")}>{t("Approve")}</Button></SpaceBetween>
          : <SpaceBetween direction="horizontal" size="xs"><Button disabled={selected.length === 0 || busy} onClick={() => void run(selected, "disconnect")}>{t("Disconnect")}</Button><Button disabled={selected.length === 0 || busy} onClick={() => openNotes()}>{t("Update notes")}</Button></SpaceBetween>)}>{t(status === "suggested" ? "Suggested connections" : "Connections")}</Header>}
        pagination={<Pagination currentPageIndex={page} pagesCount={Math.max(1, data?.pagination.totalPages ?? 1)} onChange={({ detail }) => setPage(detail.currentPageIndex)} />}
        empty={<Box textAlign="center" padding="l">{t(status === "suggested" ? "No suggestions. Generate suggestions from LLDP discovery." : "No cables recorded")}</Box>}
        columnDefinitions={[
          { id: "a", header: t("End A"), cell: cable => end(cable, "portA") },
          { id: "b", header: t("End B"), cell: cable => end(cable, "portB") },
          { id: "type", header: t("Cable"), cell: cable => [cable.cableType, cable.color, cable.labelId, cable.lengthMeters ? `${cable.lengthMeters} m` : null].filter(Boolean).join(" · ") || "—" },
          { id: "notes", header: t("Notes"), cell: cable => cable.notes ? <span title={cable.notes}>{cable.notes}</span> : "—" },
          { id: "source", header: t("Origin"), cell: cable => <CableSourceBadge source={cable.source} /> },
          ...(manage ? [{ id: "actions", header: t("Actions"), cell: (cable: Cable) => <Button variant="inline-link" onClick={() => openEdit(cable)}>{t("Edit")}</Button> }] : []),
        ]}
      />
      <Modal visible={editing !== null} onDismiss={() => setEditing(null)} header={t("Edit cable")} footer={<SpaceBetween direction="horizontal" size="xs"><Button variant="link" disabled={busy} onClick={() => setEditing(null)}>{t("common.cancel")}</Button><Button variant="primary" disabled={busy || !hasEditChanges} loading={busy} onClick={() => void saveEdit()}>{t("Save")}</Button></SpaceBetween>}>
        <SpaceBetween size="m">
          {editError && <Alert type="error">{editError}</Alert>}
          <FormField label={t("Cable type")} constraintText={t("Optional")}>
            <Input value={editForm.cableType} placeholder="Cat6, OM4, DAC…" onChange={({ detail }) => setEditForm(form => ({ ...form, cableType: detail.value }))} />
          </FormField>
          <FormField label={t("Color")} constraintText={t("Optional")}><Input value={editForm.color} onChange={({ detail }) => setEditForm(form => ({ ...form, color: detail.value }))} /></FormField>
          <FormField label={t("Label ID")} constraintText={t("Optional")}><Input value={editForm.labelId} onChange={({ detail }) => setEditForm(form => ({ ...form, labelId: detail.value }))} /></FormField>
          <FormField label={t("Length (m)")} constraintText={t("Optional")}><Input value={editForm.lengthMeters} inputMode="decimal" onChange={({ detail }) => setEditForm(form => ({ ...form, lengthMeters: detail.value }))} /></FormField>
          <FormField label={t("Notes")} constraintText={t("Saved as written. Clearing the field removes the stored note.")} stretch>
            <Textarea value={editForm.notes} rows={3} onChange={({ detail }) => setEditForm(form => ({ ...form, notes: detail.value }))} />
          </FormField>
        </SpaceBetween>
      </Modal>
      <Modal visible={notesOpen} onDismiss={() => setNotesOpen(false)} header={<Header variant="h3" counter={`(${selected.length})`}>{t("Update notes")}</Header>} footer={<SpaceBetween direction="horizontal" size="xs">
        <Button variant="link" disabled={busy} onClick={() => setNotesOpen(false)}>{t("common.cancel")}</Button>
        <Button disabled={busy || selected.length === 0} onClick={() => void applyNotes(null)} loading={busy}>{t("Clear notes")}</Button>
        <Button variant="primary" disabled={busy || selected.length === 0 || notesText.trim() === ""} onClick={() => void applyNotes(notesText)} loading={busy}>{t("Apply")}</Button>
      </SpaceBetween>}>
        <SpaceBetween size="m">
          {notesError && <Alert type="error">{notesError}</Alert>}
          <Box variant="small">{t("The memo replaces existing notes on every selected cable.")}</Box>
          <FormField label={t("Notes")} constraintText={t("Leave empty to only use Clear notes.")} stretch>
            <Textarea value={notesText} rows={3} disabled={busy} onChange={({ detail }) => setNotesText(detail.value)} />
          </FormField>
        </SpaceBetween>
      </Modal>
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
  const [notice, setNotice] = useState<Notice | null>(null);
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
    {notice && <Alert type={notice.kind} dismissible onDismiss={() => setNotice(null)}>{notice.text}</Alert>}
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
      { id: "connections", label: t("Connections"), content: <CableTable key={`c-${revision}`} status="confirmed" manage={manage} onChanged={bump} onNotice={setNotice} /> },
      { id: "suggestions", label: t("Suggestions"), content: <CableTable key={`s-${revision}`} status="suggested" manage={manage} onChanged={bump} onNotice={setNotice} /> },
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
