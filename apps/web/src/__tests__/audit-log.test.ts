import { describe, expect, it } from "vitest";
import { AUDIT_ACTION_LABELS, AUDIT_RESOURCE_LABELS, AUDIT_ROUTE_LABELS, auditActionLabel, auditResourceLabel } from "../lib/audit-log";
import { auditLogKo } from "../lib/messages/audit-log";

const en = (key: string) => key;
const ko = (key: string) => auditLogKo[key] ?? key;

describe("auditActionLabel", () => {
  it("labels explicit actions", () => {
    expect(auditActionLabel("cable.approve", ko)).toBe("케이블 제안 승인");
    expect(auditActionLabel("rack.unit.create", ko)).toBe("랙 유닛 배치");
    expect(auditActionLabel("port.sync_interfaces", en)).toBe("Sync interface ports");
    expect(auditActionLabel("rack.import", ko)).toBe("CSV 가져오기");
  });

  it("builds a verb and resource for method:path actions", () => {
    expect(auditActionLabel("post:/api/device-groups", ko)).toBe("장비 그룹 생성");
    expect(auditActionLabel("post:/api/device-groups", en)).toBe("Create device group");
    expect(auditActionLabel("put:/api/racks/:id", ko)).toBe("랙 수정");
    expect(auditActionLabel("delete:/api/dashboards/:id", en)).toBe("Delete dashboard");
    expect(auditActionLabel("post:/api/api-keys/", en)).toBe("Create API key");
  });

  it("uses route-specific labels", () => {
    expect(auditActionLabel("post:/api/rack-import/preview", ko)).toBe("CSV 가져오기 미리보기");
    expect(auditActionLabel("post:/api/auth/login", ko)).toBe("로그인");
  });

  it("falls back to a readable METHOD /path", () => {
    expect(auditActionLabel("post:/api/unknown/thing", ko)).toBe("POST /api/unknown/thing");
    expect(auditActionLabel("something.else", ko)).toBe("something.else");
  });
});

describe("auditResourceLabel", () => {
  it("translates known resources and aliases", () => {
    expect(auditResourceLabel("rack_unit", ko)).toBe("랙 유닛");
    expect(auditResourceLabel("rack-import", ko)).toBe("CSV 가져오기");
    expect(auditResourceLabel("device", en)).toBe("Device");
    expect(auditResourceLabel("custom", ko)).toBe("custom");
  });
});

describe("audit label coverage", () => {
  it("has a Korean translation for every label", () => {
    const labels = [...Object.values(AUDIT_ACTION_LABELS), ...Object.values(AUDIT_ROUTE_LABELS), ...Object.values(AUDIT_RESOURCE_LABELS), "Create {resource}", "Update {resource}", "Delete {resource}"];
    expect(labels.filter(label => !auditLogKo[label])).toEqual([]);
  });
});
