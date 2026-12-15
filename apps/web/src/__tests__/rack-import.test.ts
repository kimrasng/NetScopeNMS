import { describe, expect, it } from "vitest";
import { canImport, csvEscape, importColumns, templateCsv, type ImportPreview } from "../lib/rack-import";

const preview = (summary: Partial<ImportPreview["summary"]>): ImportPreview => ({
  kind: "placements", rows: [], newRacks: [], summary: { total: 0, create: 0, skip: 0, error: 0, ...summary },
});

describe("Rack import helpers", () => {
  it("escapes CSV fields", () => {
    expect(csvEscape("plain")).toBe("plain");
    expect(csvEscape("a,b")).toBe("\"a,b\"");
    expect(csvEscape("say \"hi\"")).toBe("\"say \"\"hi\"\"\"");
  });

  it("generates a header row and two example rows per kind with matching column counts", () => {
    for (const kind of ["placements", "cables"] as const) {
      const lines = templateCsv(kind).trim().split("\n");
      expect(lines).toHaveLength(3);
      expect(lines[0]).toBe(importColumns[kind].join(","));
      for (const line of lines) expect(line.split(",")).toHaveLength(importColumns[kind].length);
    }
  });

  it("enables confirmation only without errors and with something to create", () => {
    expect(canImport(null)).toBe(false);
    expect(canImport(preview({ total: 1, create: 1 }))).toBe(true);
    expect(canImport(preview({ total: 2, create: 1, error: 1 }))).toBe(false);
    expect(canImport(preview({ total: 1, skip: 1 }))).toBe(false);
  });
});
