export type ImportKind = "placements" | "cables";
export type ImportRowStatus = "create" | "skip" | "error";

export interface ImportPreviewRow {
  line: number;
  status: ImportRowStatus;
  message?: string;
  data: Record<string, string>;
}

export interface ImportPreview {
  kind: ImportKind;
  summary: { total: number; create: number; skip: number; error: number };
  rows: ImportPreviewRow[];
  newRacks: string[];
}

export const importColumns: Record<ImportKind, string[]> = {
  placements: ["rack", "site", "room", "total_units", "start_unit", "height_units", "face", "slot", "kind", "device", "label", "ports"],
  cables: ["a_device", "a_port", "b_device", "b_port", "cable_type", "color", "label_id", "length_m"],
};

const examples: Record<ImportKind, string[][]> = {
  placements: [
    ["A1", "HQ", "DC1", "42", "1", "1", "front", "full", "device", "sw-core-1", "", ""],
    ["A1", "HQ", "DC1", "", "2", "1", "front", "full", "patch_panel", "", "PP1", "24"],
  ],
  cables: [
    ["sw-core-1", "Gi1/0/1", "panel:PP1", "1F", "cat6", "blue", "C-0001", "2"],
    ["sw-core-1", "Gi1/0/2", "sw-access-1", "Gi1/0/48", "fiber", "", "", ""],
  ],
};

export function csvEscape(value: string) {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, "\"\"")}"` : value;
}

export function templateCsv(kind: ImportKind) {
  return [importColumns[kind], ...examples[kind]].map(row => row.map(csvEscape).join(",")).join("\n") + "\n";
}

export function templateFileName(kind: ImportKind) {
  return `rack-${kind}-template.csv`;
}

export function canImport(preview: ImportPreview | null) {
  return preview !== null && preview.summary.error === 0 && preview.summary.create > 0;
}
