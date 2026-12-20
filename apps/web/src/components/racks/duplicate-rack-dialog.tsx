"use client";
import { useEffect, useState } from "react";
import Alert from "@cloudscape-design/components/alert";
import Button from "@cloudscape-design/components/button";
import Form from "@cloudscape-design/components/form";
import FormField from "@cloudscape-design/components/form-field";
import Input from "@cloudscape-design/components/input";
import Modal from "@cloudscape-design/components/modal";
import SpaceBetween from "@cloudscape-design/components/space-between";
import Box from "@cloudscape-design/components/box";
import { useI18n } from "@/lib/i18n";
import { translateApiMessage } from "@/lib/api-error-message";
import { apiPost } from "@/lib/api";

interface DuplicateRackDialogProps {
  visible: boolean;
  onDismiss: () => void;
  rack: { id: string; name: string };
  onDuplicated: (rackId: string) => void;
}

interface DuplicateResult {
  rack: { id: string };
  units: number;
  ports: number;
  cables: number;
}

// Duplicating a rack copies passive equipment and reservations, and turns managed placements into
// anonymous reserved spaces. Cables are never copied.
export function DuplicateRackDialog({ visible, onDismiss, rack, onDuplicated }: DuplicateRackDialogProps) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DuplicateResult | null>(null);

  useEffect(() => {
    if (visible) { setName(`${rack.name} copy`); setNameError(""); setError(""); setResult(null); }
  }, [visible, rack.name]);

  const submit = async () => {
    if (!name.trim()) { setNameError(t("Name is required.")); return; }
    setBusy(true); setError(""); setNameError("");
    try {
      const created = await apiPost<DuplicateResult>(`/api/racks/${rack.id}/duplicate`, { name: name.trim() });
      setResult(created);
      onDuplicated(created.rack.id);
    } catch (err) { setError(err instanceof Error ? translateApiMessage(err.message, t) : t("Save failed")); }
    finally { setBusy(false); }
  };

  return <Modal visible={visible} onDismiss={onDismiss} header={t("Duplicate rack")} footer={
    <SpaceBetween direction="horizontal" size="xs">
      <Button variant="link" disabled={busy} onClick={onDismiss}>{t("common.cancel")}</Button>
      <Button loading={busy} variant="primary" onClick={submit}>{t("Duplicate rack")}</Button>
    </SpaceBetween>
  }>
    <Form errorText={error}>
      <SpaceBetween size="m">
        <FormField label={t("New rack name")} errorText={nameError}>
          <Input value={name} onChange={({ detail }) => { setNameError(""); setName(detail.value); }} />
        </FormField>
        <Box color="text-body-secondary">{t("Managed devices are not duplicated. Their rack spaces become reservations, and no cables are copied.")}</Box>
        {result && <Alert type="success">{t("Rack duplicated.")}</Alert>}
      </SpaceBetween>
    </Form>
  </Modal>;
}
