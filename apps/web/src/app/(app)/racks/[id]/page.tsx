"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import ContentLayout from "@cloudscape-design/components/content-layout";
import Header from "@cloudscape-design/components/header";
import SpaceBetween from "@cloudscape-design/components/space-between";
import Container from "@cloudscape-design/components/container";
import ColumnLayout from "@cloudscape-design/components/column-layout";
import Grid from "@cloudscape-design/components/grid";
import SegmentedControl from "@cloudscape-design/components/segmented-control";
import Select, { type SelectProps } from "@cloudscape-design/components/select";
import Input from "@cloudscape-design/components/input";
import Form from "@cloudscape-design/components/form";
import FormField from "@cloudscape-design/components/form-field";
import Button from "@cloudscape-design/components/button";
import Alert from "@cloudscape-design/components/alert";
import Modal from "@cloudscape-design/components/modal";
import Box from "@cloudscape-design/components/box";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Spinner from "@cloudscape-design/components/spinner";
import { RackElevation } from "@/components/racks/rack-elevation";
import { DuplicateRackDialog } from "@/components/racks/duplicate-rack-dialog";
import { PortsTable } from "@/components/racks/ports-table";
import { useApi } from "@/hooks/use-api";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";
import { translateApiMessage } from "@/lib/api-error-message";
import { canManageRacks } from "@/lib/permissions";
import { apiDelete, apiPost, apiPut } from "@/lib/api";
import { unitLabelRange } from "@/lib/rack-layout";
import type { Device, PaginatedResponse, RackDetail, RackFace, RackSlot, RackUnit, RackUnitKind } from "@/lib/types";

const KINDS: RackUnitKind[] = ["device", "patch_panel", "pdu", "blank", "other", "reserved"];
const FACES: RackFace[] = ["front", "rear", "both"];
const SLOTS: RackSlot[] = ["full", "left", "right"];
const STATUS_TYPE = { up: "success", down: "error", warning: "warning", unknown: "stopped", maintenance: "in-progress" } as const;

interface UnitForm { id?: string; kind: RackUnitKind; deviceId: string; label: string; startUnit: string; heightUnits: string; face: RackFace; slot: RackSlot }

export default function RackDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useI18n();
  const router = useRouter();
  const { user } = useAuth();
  const manage = canManageRacks(user);
  const { data: rack, loading, error, refetch } = useApi<RackDetail>(`/api/racks/${id}`);
  const devices = useApi<PaginatedResponse<Device>>("/api/devices", { limit: 200 });
  const [face, setFace] = useState<"front" | "rear">("front");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [form, setForm] = useState<UnitForm | null>(null);
  const [deleting, setDeleting] = useState<RackUnit | null>(null);
  const [duplicating, setDuplicating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [moveError, setMoveError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [panelMessage, setPanelMessage] = useState<{ type: "error" | "success"; text: string } | null>(null);
  const [portsRevision, setPortsRevision] = useState(0);

  const selected = rack?.units.find(unit => unit.id === selectedId) ?? null;
  const placedDeviceIds = useMemo(() => new Set((rack?.units ?? []).map(unit => unit.deviceId).filter(Boolean)), [rack]);
  const deviceOptions = useMemo<SelectProps.Option[]>(() => (devices.data?.data ?? []).map(device => ({ value: device.id, label: device.name, description: device.ip, disabled: placedDeviceIds.has(device.id) && device.id !== form?.deviceId })), [devices.data, placedDeviceIds, form?.deviceId]);
  const kindOptions = KINDS.map(kind => ({ value: kind, label: t(`rackUnit.${kind}`) }));
  const faceOptions = FACES.map(value => ({ value, label: t(`rackFace.${value}`) }));
  const slotOptions = SLOTS.map(value => ({ value, label: t(`rackSlot.${value}`) }));

  const unitName = (unit: RackUnit) => (unit.restricted ? t("Restricted") : unit.deviceName ?? unit.label ?? "") || (unit.kind === "reserved" ? t("rackUnit.reserved") : "");

  const openForm = (next: UnitForm) => { setFormError(""); setFieldErrors({}); setForm(next); };
  const openAdd = (startUnit?: number, slot: RackSlot = "full") => openForm({ kind: "device", deviceId: "", label: "", startUnit: String(startUnit ?? 1), heightUnits: "1", face, slot });
  const openEdit = (unit: RackUnit) => openForm({ id: unit.id, kind: unit.kind, deviceId: unit.deviceId ?? "", label: unit.label ?? "", startUnit: String(unit.startUnit), heightUnits: String(unit.heightUnits), face: unit.face, slot: unit.slot });

  const changeForm = (next: UnitForm) => { setFormError(""); setForm(next); };

  const save = async () => {
    if (!form || !rack) return;
    setFormError("");
    const errors: Record<string, string> = {};
    const startUnit = Number(form.startUnit);
    const heightUnits = Number(form.heightUnits);
    if (!form.id && form.kind === "device" && !form.deviceId) errors.deviceId = t("Choose a device.");
    if (form.kind !== "device" && !form.label.trim()) errors.label = t("Label is required.");
    if (!Number.isInteger(startUnit) || startUnit < 1 || startUnit > rack.totalUnits) errors.startUnit = t("Enter a unit inside the rack.");
    if (!Number.isInteger(heightUnits) || heightUnits < 1 || startUnit + heightUnits - 1 > rack.totalUnits) errors.heightUnits = t("The equipment does not fit in the rack.");
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;
    setBusy(true); setFormError("");
    try {
      if (form.id) await apiPut(`/api/racks/units/${form.id}`, { startUnit, heightUnits, face: form.face, slot: form.slot, ...(form.kind !== "device" ? { label: form.label.trim() } : {}) });
      else await apiPost(`/api/racks/${id}/units`, { kind: form.kind, deviceId: form.kind === "device" ? form.deviceId : null, label: form.kind === "device" ? null : form.label.trim(), startUnit, heightUnits, face: form.face, slot: form.slot });
      setForm(null); await refetch();
    } catch (err) { setFormError(err instanceof Error ? translateApiMessage(err.message, t) : t("Save failed")); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    if (!deleting) return;
    setBusy(true); setFormError("");
    try { await apiDelete(`/api/racks/units/${deleting.id}`); if (selectedId === deleting.id) setSelectedId(null); setDeleting(null); await refetch(); }
    catch (err) { setFormError(err instanceof Error ? translateApiMessage(err.message, t) : t("Deletion failed")); }
    finally { setBusy(false); }
  };
  const generatePorts = async (unit: RackUnit, count: number) => {
    setBusy(true); setPanelMessage(null);
    try { await apiPost(`/api/racks/units/${unit.id}/patch-panel-ports`, { count }); setPanelMessage({ type: "success", text: t("Patch panel ports created.") }); setPortsRevision(value => value + 1); await refetch(); }
    catch (err) { setPanelMessage({ type: "error", text: err instanceof Error ? translateApiMessage(err.message, t) : t("Save failed") }); }
    finally { setBusy(false); }
  };
  const syncInterfaces = async (unit: RackUnit) => {
    if (!unit.deviceId) return;
    setBusy(true); setPanelMessage(null);
    try { const result = await apiPost<{ created: number }>(`/api/cables/devices/${unit.deviceId}/ports/sync-interfaces`); setPanelMessage({ type: "success", text: `${t("Ports created from interfaces:")} ${result.created}` }); setPortsRevision(value => value + 1); await refetch(); }
    catch (err) { setPanelMessage({ type: "error", text: err instanceof Error ? translateApiMessage(err.message, t) : t("Save failed") }); }
    finally { setBusy(false); }
  };
  // Keyboard placement move: one rack unit up or down inside the same rack, with conflict feedback.
  const moveUnit = async (unit: RackUnit, direction: "up" | "down") => {
    if (!rack) return;
    const step = rack.descendingUnits ? (direction === "up" ? -1 : 1) : (direction === "up" ? 1 : -1);
    const target = unit.startUnit + step;
    setMoveError("");
    setBusy(true);
    try {
      await apiPut(`/api/racks/units/${unit.id}`, { startUnit: target });
      await refetch();
      setPanelMessage({ type: "success", text: `${t("Placement moved.")} ${unitLabelRange(target, unit.heightUnits)}` });
    } catch (err) {
      setMoveError(err instanceof Error ? translateApiMessage(err.message, t) : t("Save failed"));
    } finally { setBusy(false); }
  };
  const atTop = selected && rack ? (rack.descendingUnits ? selected.startUnit === 1 : selected.startUnit + selected.heightUnits - 1 === rack.totalUnits) : false;
  const atBottom = selected && rack ? (rack.descendingUnits ? selected.startUnit + selected.heightUnits - 1 === rack.totalUnits : selected.startUnit === 1) : false;
  const targetUp = selected && rack ? selected.startUnit + (rack.descendingUnits ? -1 : 1) : 0;
  const targetDown = selected && rack ? selected.startUnit + (rack.descendingUnits ? 1 : -1) : 0;
  const moveUnitWithKeyboard = (unit: RackUnit, key: string) => {
    if (unit.id !== selectedId) setSelectedId(unit.id);
    void moveUnit(unit, key === "ArrowUp" ? "up" : "down");
  };
  const [panelCount, setPanelCount] = useState("24");

  if (loading && !rack) return <Box textAlign="center" padding="xxl"><Spinner size="large" /></Box>;
  if (error || !rack) return <Alert type="error" action={<Button onClick={() => router.push("/racks")}>{t("Racks")}</Button>}>{error ? translateApiMessage(error, t) : t("Rack not found")}</Alert>;

  const kindLabel = (unit: RackUnit) => t(`rackUnit.${unit.kind}`);
  const slotSuffix = (unit: RackUnit) => unit.slot === "full" ? "" : ` · ${t(`rackSlot.${unit.slot}`)}`;
  return <ContentLayout header={<Header variant="h1" description={[rack.site, rack.room].filter(Boolean).join(" · ") || undefined} actions={manage && <SpaceBetween direction="horizontal" size="xs"><Button onClick={() => setDuplicating(true)}>{t("Duplicate rack")}</Button><Button variant="primary" onClick={() => openAdd()}>{t("Add equipment")}</Button></SpaceBetween>}>{rack.name}</Header>}>
    <Grid gridDefinition={[{ colspan: { default: 12, m: 5 } }, { colspan: { default: 12, m: 7 } }]}>
      <Container header={<Header variant="h2" description={`${rack.totalUnits}U · ${t("Click an empty unit to place equipment. Use the up and down arrow keys to move the selected unit.")}`} actions={<SegmentedControl selectedId={face} onChange={({ detail }) => setFace(detail.selectedId as "front" | "rear")} label={t("Rack face")} options={[{ id: "front", text: t("rackFace.front") }, { id: "rear", text: t("rackFace.rear") }]} />}>{t("Rack elevation")}</Header>}>
        <RackElevation rack={rack} face={face} selectedUnitId={selectedId} canEdit={manage} onSelectUnit={unit => { setPanelMessage(null); setSelectedId(unit.id); }} onSelectFree={openAdd}
          freeLabel={(unit, slot) => `${slot === "left" ? t("Place equipment on the left") : slot === "right" ? t("Place equipment on the right") : t("Place equipment at")} U${unit}`} unitAriaLabel={(unit, range) => `${unitName(unit)}${unit.slot !== "full" ? `, ${t(`rackSlot.${unit.slot}`)}` : ""}, ${range}`}
          onUnitKeyDown={manage ? moveUnitWithKeyboard : undefined} />
      </Container>
      <SpaceBetween size="l">
        {!selected ? <Container><Box textAlign="center" color="text-body-secondary" padding="l">{t("Select equipment in the rack to see its details and cabling.")}</Box></Container> : <SpaceBetween size="l">
          <Container header={<Header variant="h2" actions={manage && !selected.restricted && <SpaceBetween direction="horizontal" size="xs"><Button disabled={atTop || busy} onClick={() => void moveUnit(selected, "up")} ariaLabel={t("Move up 1U") + (atTop ? "" : ` (U${targetUp})`)}>{t("Move up 1U")}</Button><Button disabled={atBottom || busy} onClick={() => void moveUnit(selected, "down")} ariaLabel={t("Move down 1U") + (atBottom ? "" : ` (U${targetDown})`)}>{t("Move down 1U")}</Button><Button onClick={() => openEdit(selected)}>{t("common.edit")}</Button><Button onClick={() => { setFormError(""); setDeleting(selected); }}>{t("Remove from rack")}</Button></SpaceBetween>}>{selected.restricted ? t("Restricted") : unitName(selected)}</Header>}>
            <ColumnLayout columns={3} variant="text-grid">
              <div><Box variant="awsui-key-label">{t("Position")}</Box>{unitLabelRange(selected.startUnit, selected.heightUnits)} · {rack.name}</div>
              <div><Box variant="awsui-key-label">{t("Face")}</Box>{t(`rackFace.${selected.face}`)}{slotSuffix(selected)}</div>
              <div><Box variant="awsui-key-label">{t("common.type")}</Box>{kindLabel(selected)}</div>
              {selected.deviceId && selected.deviceStatus && <div><Box variant="awsui-key-label">{t("common.status")}</Box><StatusIndicator type={STATUS_TYPE[selected.deviceStatus]}>{t(`status.${selected.deviceStatus}`)}</StatusIndicator></div>}
              {selected.deviceIp && <div><Box variant="awsui-key-label">{t("device.ip")}</Box>{selected.deviceIp}</div>}
              {selected.deviceId && <div><Box variant="awsui-key-label">{t("Device")}</Box><Link href={`/devices/${selected.deviceId}`}>{selected.deviceName}</Link></div>}
            </ColumnLayout>
          </Container>
          {moveError && <Alert type="error">{moveError}</Alert>}
          {panelMessage && <Alert type={panelMessage.type} dismissible onDismiss={() => setPanelMessage(null)}>{panelMessage.text}</Alert>}
          {!selected.restricted && selected.kind === "device" && selected.deviceId && <PortsTable key={`${selected.id}-${portsRevision}`} deviceId={selected.deviceId} canEdit={manage} actions={manage && <Button loading={busy} onClick={() => void syncInterfaces(selected)}>{t("Import interfaces as ports")}</Button>} />}
          {selected.kind === "patch_panel" && <PortsTable key={`${selected.id}-${portsRevision}`} rackUnitId={selected.id} canEdit={manage} actions={manage && <FormField label={t("Number of port pairs (front/rear)")} constraintText={t("Each pair creates a front and a rear port")}><SpaceBetween direction="horizontal" size="xs"><Input inputMode="numeric" value={panelCount} onChange={({ detail }) => setPanelCount(detail.value)} /><Button loading={busy} onClick={() => { const count = Number(panelCount); if (Number.isInteger(count) && count >= 1 && count <= 96) void generatePorts(selected, count); else setPanelMessage({ type: "error", text: t("Enter a whole number between 1 and 96.") }); }}>{t("Generate ports")}</Button></SpaceBetween></FormField>} />}
        </SpaceBetween>}
      </SpaceBetween>
    </Grid>

    <Modal visible={!!form} onDismiss={() => setForm(null)} header={t(form?.id ? "Edit placement" : "Add equipment")} footer={<SpaceBetween direction="horizontal" size="xs"><Button variant="link" disabled={busy} onClick={() => setForm(null)}>{t("common.cancel")}</Button><Button loading={busy} variant="primary" onClick={save}>{t("common.save")}</Button></SpaceBetween>}>
      {form && <Form errorText={formError}><SpaceBetween size="m">
        {!form.id && <FormField label={t("Equipment type")}><Select selectedOption={kindOptions.find(option => option.value === form.kind) ?? null} options={kindOptions} onChange={({ detail }) => changeForm({ ...form, kind: detail.selectedOption.value as RackUnitKind })} /></FormField>}
        {form.kind === "device" && !form.id && <FormField label={t("Device")} errorText={fieldErrors.deviceId}><Select selectedOption={deviceOptions.find(option => option.value === form.deviceId) ?? null} options={deviceOptions} filteringType="auto" statusType={devices.loading ? "loading" : "finished"} placeholder={t("Choose a device")} onChange={({ detail }) => changeForm({ ...form, deviceId: detail.selectedOption.value ?? "" })} /></FormField>}
        {form.kind !== "device" && <FormField label={t("Label")} errorText={fieldErrors.label}><Input value={form.label} onChange={({ detail }) => changeForm({ ...form, label: detail.value })} /></FormField>}
        <FormField label={t("Start unit")} errorText={fieldErrors.startUnit}><Input inputMode="numeric" value={form.startUnit} onChange={({ detail }) => changeForm({ ...form, startUnit: detail.value })} /></FormField>
        <FormField label={t("Height (U)")} errorText={fieldErrors.heightUnits}><Input inputMode="numeric" value={form.heightUnits} onChange={({ detail }) => changeForm({ ...form, heightUnits: detail.value })} /></FormField>
        <FormField label={t("Face")}><Select selectedOption={faceOptions.find(option => option.value === form.face) ?? null} options={faceOptions} onChange={({ detail }) => changeForm({ ...form, face: detail.selectedOption.value as RackFace })} /></FormField>
        <FormField label={t("Slot")}><Select selectedOption={slotOptions.find(option => option.value === form.slot) ?? null} options={slotOptions} onChange={({ detail }) => changeForm({ ...form, slot: detail.selectedOption.value as RackSlot })} /></FormField>
      </SpaceBetween></Form>}
    </Modal>
    <Modal visible={!!deleting} header={t("Remove from rack")} onDismiss={() => setDeleting(null)} footer={<SpaceBetween direction="horizontal" size="xs"><Button variant="link" onClick={() => setDeleting(null)}>{t("common.cancel")}</Button><Button loading={busy} variant="primary" onClick={remove}>{t("Remove")}</Button></SpaceBetween>}><SpaceBetween size="m">{formError && <Alert type="error">{formError}</Alert>}<Box variant="strong">{deleting?.deviceName ?? deleting?.label}</Box><Box>{t("Remove this equipment from the rack? Patch panel ports and their cables are deleted. Devices remain monitored.")}</Box></SpaceBetween></Modal>
    {duplicating && <DuplicateRackDialog visible={duplicating} onDismiss={() => setDuplicating(false)} rack={rack} onDuplicated={rackId => { setDuplicating(false); router.push(`/racks/${rackId}`); }} />}
  </ContentLayout>;
}
