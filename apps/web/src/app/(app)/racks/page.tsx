"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import ContentLayout from "@cloudscape-design/components/content-layout";
import Header from "@cloudscape-design/components/header";
import SpaceBetween from "@cloudscape-design/components/space-between";
import Input from "@cloudscape-design/components/input";
import Textarea from "@cloudscape-design/components/textarea";
import Toggle from "@cloudscape-design/components/toggle";
import Form from "@cloudscape-design/components/form";
import FormField from "@cloudscape-design/components/form-field";
import Button from "@cloudscape-design/components/button";
import Alert from "@cloudscape-design/components/alert";
import Table from "@cloudscape-design/components/table";
import Modal from "@cloudscape-design/components/modal";
import Box from "@cloudscape-design/components/box";
import ProgressBar from "@cloudscape-design/components/progress-bar";
import { useCollection } from "@cloudscape-design/collection-hooks";
import TextFilter from "@cloudscape-design/components/text-filter";
import { DuplicateRackDialog } from "@/components/racks/duplicate-rack-dialog";
import { useApi } from "@/hooks/use-api";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";
import { translateApiMessage } from "@/lib/api-error-message";
import { canManageRacks } from "@/lib/permissions";
import { apiDelete, apiPost, apiPut } from "@/lib/api";
import type { Rack } from "@/lib/types";

interface RackForm { id?: string; name: string; site: string; room: string; totalUnits: string; descendingUnits: boolean; notes: string }
const emptyForm: RackForm = { name: "", site: "", room: "", totalUnits: "42", descendingUnits: false, notes: "" };

export default function RacksPage() {
  const { t } = useI18n();
  const router = useRouter();
  const { user } = useAuth();
  const manage = canManageRacks(user);
  const { data, loading, error, refetch } = useApi<{ data: Rack[] }>("/api/racks");
  const [editing, setEditing] = useState<RackForm | null>(null);
  const [deleting, setDeleting] = useState<Rack | null>(null);
  const [duplicating, setDuplicating] = useState<Rack | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [nameError, setNameError] = useState("");
  const [unitsError, setUnitsError] = useState("");
  const { items, collectionProps, filterProps } = useCollection(data?.data ?? [], {
    filtering: { fields: ["name", "site", "room"], empty: <Box textAlign="center" padding="l">{t("No racks")}</Box>, noMatch: <Box textAlign="center" padding="l">{t("No matches")}</Box> },
    sorting: { defaultState: { sortingColumn: { sortingField: "name" } } },
  });
  const open = (form: RackForm) => { setFormError(""); setNameError(""); setUnitsError(""); setEditing(form); };
  const save = async () => {
    if (!editing) return;
    const totalUnits = Number(editing.totalUnits);
    if (!editing.name.trim()) { setNameError(t("Name is required.")); return; }
    if (!Number.isInteger(totalUnits) || totalUnits < 1 || totalUnits > 100) { setUnitsError(t("Enter a whole number between 1 and 100.")); return; }
    setBusy(true); setFormError(""); setNameError(""); setUnitsError("");
    const body = { name: editing.name.trim(), site: editing.site.trim() || null, room: editing.room.trim() || null, totalUnits, descendingUnits: editing.descendingUnits, notes: editing.notes.trim() || null };
    try { if (editing.id) await apiPut(`/api/racks/${editing.id}`, body); else await apiPost("/api/racks", body); setEditing(null); await refetch(); }
    catch (err) { setFormError(err instanceof Error ? translateApiMessage(err.message, t) : t("Save failed")); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    if (!deleting) return;
    setBusy(true); setFormError("");
    try { await apiDelete(`/api/racks/${deleting.id}`); setDeleting(null); await refetch(); }
    catch (err) { setFormError(err instanceof Error ? translateApiMessage(err.message, t) : t("Deletion failed")); }
    finally { setBusy(false); }
  };

  return <ContentLayout header={<Header variant="h1" description={t("Track where equipment sits in each rack and how it is cabled.")} actions={manage && <SpaceBetween direction="horizontal" size="xs"><Button onClick={() => router.push("/racks/import")}>{t("Import CSV")}</Button><Button variant="primary" onClick={() => open(emptyForm)}>{t("Create rack")}</Button></SpaceBetween>}>{t("Racks")}</Header>}><SpaceBetween size="m">
    {error && <Alert type="error">{error}</Alert>}
    <Table {...collectionProps} loading={loading} items={items} filter={<TextFilter {...filterProps} filteringPlaceholder={t("Find racks")} />}
      columnDefinitions={[
        { id: "name", header: t("common.name"), sortingField: "name", cell: rack => <Button variant="inline-link" onClick={() => router.push(`/racks/${rack.id}`)}>{rack.name}</Button> },
        { id: "site", header: t("Site"), sortingField: "site", cell: rack => rack.site ?? "—" },
        { id: "room", header: t("Room"), sortingField: "room", cell: rack => rack.room ?? "—" },
        { id: "usage", header: t("Space used"), cell: rack => <SpaceBetween size="xxxs"><ProgressBar value={Math.min(100, Math.round(((rack.usedUnits ?? 0) / rack.totalUnits) * 100))} variant="standalone" ariaLabel={`${rack.usedUnits ?? 0} / ${rack.totalUnits}U`} /><Box variant="small" color="text-body-secondary">{`${rack.usedUnits ?? 0} / ${rack.totalUnits}U`}</Box></SpaceBetween> },
        { id: "devices", header: t("Devices"), cell: rack => rack.deviceCount ?? 0 },
        ...(manage ? [{ id: "actions", header: t("common.actions"), cell: (rack: Rack) => <SpaceBetween direction="horizontal" size="s"><Button variant="inline-link" onClick={() => open({ id: rack.id, name: rack.name, site: rack.site ?? "", room: rack.room ?? "", totalUnits: String(rack.totalUnits), descendingUnits: rack.descendingUnits, notes: rack.notes ?? "" })}>{t("common.edit")}</Button><Button variant="inline-link" onClick={() => setDuplicating(rack)}>{t("Duplicate rack")}</Button><Button variant="inline-link" onClick={() => { setFormError(""); setDeleting(rack); }}>{t("common.delete")}</Button></SpaceBetween> }] : []),
      ]} />
    <Modal visible={!!editing} onDismiss={() => setEditing(null)} header={t(editing?.id ? "Edit rack" : "Create rack")} footer={<SpaceBetween direction="horizontal" size="xs"><Button variant="link" disabled={busy} onClick={() => setEditing(null)}>{t("common.cancel")}</Button><Button loading={busy} variant="primary" onClick={save}>{t("Save rack")}</Button></SpaceBetween>}>
      {editing && <Form errorText={formError}><SpaceBetween size="m">
        <FormField label={t("common.name")} errorText={nameError}><Input value={editing.name} onChange={({ detail }) => { setNameError(""); setEditing({ ...editing, name: detail.value }); }} /></FormField>
        <FormField label={t("Site")} constraintText={t("Optional")}><Input value={editing.site} onChange={({ detail }) => setEditing({ ...editing, site: detail.value })} /></FormField>
        <FormField label={t("Room")} constraintText={t("Optional")}><Input value={editing.room} onChange={({ detail }) => setEditing({ ...editing, room: detail.value })} /></FormField>
        <FormField label={t("Height (U)")} errorText={unitsError}><Input inputMode="numeric" value={editing.totalUnits} onChange={({ detail }) => { setUnitsError(""); setEditing({ ...editing, totalUnits: detail.value }); }} /></FormField>
        <Toggle checked={editing.descendingUnits} onChange={({ detail }) => setEditing({ ...editing, descendingUnits: detail.checked })} description={t("Number units from the top of the rack instead of the bottom.")}>{t("Top-down numbering")}</Toggle>
        <FormField label={t("Notes")} constraintText={t("Optional")}><Textarea value={editing.notes} onChange={({ detail }) => setEditing({ ...editing, notes: detail.value })} /></FormField>
      </SpaceBetween></Form>}
    </Modal>
    <Modal visible={!!deleting} header={t("Delete rack")} onDismiss={() => setDeleting(null)} footer={<SpaceBetween direction="horizontal" size="xs"><Button variant="link" onClick={() => setDeleting(null)}>{t("common.cancel")}</Button><Button loading={busy} variant="primary" onClick={remove}>{t("common.delete")}</Button></SpaceBetween>}><SpaceBetween size="m">{formError && <Alert type="error">{formError}</Alert>}<Box variant="strong">{deleting?.name}</Box><Box>{t("Delete this rack? Placements, patch panel ports and their cables are removed. Devices remain available.")}</Box></SpaceBetween></Modal>
    {duplicating && <DuplicateRackDialog visible={!!duplicating} onDismiss={() => setDuplicating(null)} rack={duplicating} onDuplicated={() => { setDuplicating(null); void refetch(); }} />}
  </SpaceBetween></ContentLayout>;
}
