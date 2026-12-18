"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import ContentLayout from "@cloudscape-design/components/content-layout";
import Container from "@cloudscape-design/components/container";
import Header from "@cloudscape-design/components/header";
import SpaceBetween from "@cloudscape-design/components/space-between";
import Tiles from "@cloudscape-design/components/tiles";
import FileUpload from "@cloudscape-design/components/file-upload";
import FormField from "@cloudscape-design/components/form-field";
import Textarea from "@cloudscape-design/components/textarea";
import Button from "@cloudscape-design/components/button";
import Alert from "@cloudscape-design/components/alert";
import Table from "@cloudscape-design/components/table";
import Pagination from "@cloudscape-design/components/pagination";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Box from "@cloudscape-design/components/box";
import ColumnLayout from "@cloudscape-design/components/column-layout";
import { useCollection } from "@cloudscape-design/collection-hooks";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";
import { translateApiMessage } from "@/lib/api-error-message";
import { canManageRacks } from "@/lib/permissions";
import { apiPost } from "@/lib/api";
import { canImport, templateCsv, templateFileName, type ImportKind, type ImportPreview, type ImportPreviewRow } from "@/lib/rack-import";

const MAX_CSV_BYTES = 1_000_000;

export default function RackImportPage() {
  const { t } = useI18n();
  const router = useRouter();
  const { user } = useAuth();
  const [kind, setKind] = useState<ImportKind>("placements");
  const [csv, setCsv] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ created: number; skipped: number } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [importing, setImporting] = useState(false);
  const { items, collectionProps, paginationProps } = useCollection<ImportPreviewRow>(preview?.rows ?? [], {
    pagination: { pageSize: 50 },
    sorting: {},
  });

  const reset = () => { setPreview(null); setResult(null); setError(""); };
  const changeCsv = (value: string) => { setCsv(value); reset(); };
  const changeKind = (next: ImportKind) => { setKind(next); reset(); };

  const readFile = async (selected: File[]) => {
    setFiles(selected); setFileError("");
    const file = selected[0];
    if (!file) return;
    if (file.size > MAX_CSV_BYTES) { setFileError(t("The file is larger than 1 MB.")); return; }
    try { changeCsv(await file.text()); }
    catch { setFileError(t("The file could not be read.")); }
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([templateCsv(kind)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = templateFileName(kind);
    link.click();
    URL.revokeObjectURL(url);
  };

  const runPreview = async () => {
    setPreviewing(true); reset();
    try { setPreview(await apiPost<ImportPreview>("/api/rack-import/preview", { kind, csv })); }
    catch (err) { setError(err instanceof Error ? translateApiMessage(err.message, t) : t("Request failed")); }
    finally { setPreviewing(false); }
  };

  const runImport = async () => {
    setImporting(true); setError("");
    try {
      setResult(await apiPost<{ created: number; skipped: number }>("/api/rack-import/commit", { kind, csv }));
      setPreview(null);
    } catch (err) { setError(err instanceof Error ? translateApiMessage(err.message, t) : t("Request failed")); }
    finally { setImporting(false); }
  };

  if (!canManageRacks(user)) {
    return <Alert type="error" header={t("Access denied")}>{t("Your current role or resource scope does not allow this page.")}</Alert>;
  }

  const status = (row: ImportPreviewRow) => row.status === "create" ? <StatusIndicator type="success">{t("Will create")}</StatusIndicator>
    : row.status === "error" ? <StatusIndicator type="error">{t("Error")}</StatusIndicator>
    : <StatusIndicator type="stopped">{t("Skipped")}</StatusIndicator>;

  return <ContentLayout header={<Header variant="h1" description={t("Add rack placements or cables in bulk from a CSV file. Nothing is saved until you confirm the preview.")} actions={<Button iconName="download" onClick={download}>{t("Download template")}</Button>}>{t("Import CSV")}</Header>}><SpaceBetween size="m">
    {result && <Alert type="success" header={t("Import completed")} action={<Button onClick={() => router.push("/racks")}>{t("Back to racks")}</Button>}>{`${t("Created")}: ${result.created} · ${t("Skipped")}: ${result.skipped}`}</Alert>}
    {error && <Alert type="error">{error}</Alert>}
    <Container header={<Header variant="h2">{t("CSV data")}</Header>}><SpaceBetween size="m">
      <FormField label={t("Import type")}>
        <Tiles value={kind} onChange={({ detail }) => changeKind(detail.value === "cables" ? "cables" : "placements")} items={[
          { value: "placements", label: t("Rack placements"), description: t("Racks, devices, patch panels and other units placed in racks.") },
          { value: "cables", label: t("Cables"), description: t("Cables between device ports and patch panel ports.") },
        ]} />
      </FormField>
      {kind === "cables" && <Alert type="info">{t("Ports that do not exist on a device are created automatically. Write a patch panel as panel:<label>; its ports must already exist.")}</Alert>}
      <FormField label={t("CSV file")} constraintText={t("Optional")} errorText={fileError}>
        <FileUpload value={files} onChange={({ detail }) => { void readFile(detail.value); }} accept=".csv,text/csv" i18nStrings={{
          uploadButtonText: () => t("Choose file"),
          dropzoneText: () => t("Drop a CSV file to upload"),
          removeFileAriaLabel: () => t("Remove file"),
          limitShowFewer: t("Show fewer files"),
          limitShowMore: t("Show more files"),
          errorIconAriaLabel: t("Error"),
        }} />
      </FormField>
      <FormField label={t("Or paste CSV")}>
        <Textarea value={csv} rows={10} spellcheck={false} placeholder={templateCsv(kind)} onChange={({ detail }) => changeCsv(detail.value)} />
      </FormField>
      <Button variant="primary" loading={previewing} disabled={!csv.trim()} onClick={runPreview}>{t("Preview")}</Button>
    </SpaceBetween></Container>
    {preview && <Container header={<Header variant="h2">{t("Summary")}</Header>}><SpaceBetween size="s">
      <ColumnLayout columns={3} variant="text-grid">
        <div><Box variant="awsui-key-label">{t("Will create")}</Box><StatusIndicator type="success">{preview.summary.create}</StatusIndicator></div>
        <div><Box variant="awsui-key-label">{t("Skipped")}</Box><StatusIndicator type="stopped">{preview.summary.skip}</StatusIndicator></div>
        <div><Box variant="awsui-key-label">{t("Errors")}</Box><StatusIndicator type={preview.summary.error > 0 ? "error" : "success"}>{preview.summary.error}</StatusIndicator></div>
      </ColumnLayout>
      {preview.newRacks.length > 0 && <Box>{`${t("New racks")}: ${preview.newRacks.join(", ")}`}</Box>}
      {preview.summary.error > 0 && <Alert type="warning">{t("Fix the rows with errors and preview again before importing.")}</Alert>}
    </SpaceBetween></Container>}
    {preview && <Table {...collectionProps} items={items} trackBy="line" variant="container" wrapLines
      pagination={<Pagination {...paginationProps} />}
      header={<Header variant="h2" counter={`(${preview.summary.total})`} actions={<Button variant="primary" loading={importing} disabled={!canImport(preview)} onClick={runImport}>{t("Import")}</Button>}>{t("Preview")}</Header>}
      empty={<Box textAlign="center" padding="l">{t("No rows")}</Box>}
      columnDefinitions={[
        { id: "line", header: t("Line"), cell: row => row.line, width: 80 },
        { id: "status", header: t("Status"), cell: status, width: 140 },
        { id: "message", header: t("Message"), cell: row => row.message ? translateApiMessage(row.message, t) : "—" },
        { id: "data", header: t("Data"), cell: row => Object.values(row.data).filter(Boolean).join(" · ") },
      ]} />}
  </SpaceBetween></ContentLayout>;
}
