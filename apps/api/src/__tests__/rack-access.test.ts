import { describe, it, expect } from "vitest";
import type { FastifyRequest } from "fastify";
import { PgDialect } from "drizzle-orm/pg-core";
import { racks, type Database } from "@netpulse/shared";
import { assertRackVisible, rackVisible, visibleDeviceCount, visibleRackIds } from "../services/rack-access.js";
import { assertRestrictedScopeNotEmpty, EMPTY_RESTRICTED_SCOPE_MESSAGE } from "../services/access.js";

const dialect = new PgDialect();
const requestFor = (userDeviceIds: string[] | null, db?: Database) => ({ userDeviceIds, server: { db } }) as unknown as FastifyRequest;
const render = (request: FastifyRequest) => dialect.sqlToQuery(rackVisible(request, racks.id));
const fakeDb = (rows: Array<{ rackId: string }>) => {
  const calls: unknown[] = [];
  const db = { selectDistinct: () => ({ from: () => ({ where: (condition: unknown) => { calls.push(condition); return Promise.resolve(rows); } }) }) } as unknown as Database;
  return { db, calls };
};

describe("Rack visibility for restricted users", () => {
  it("does not filter racks for unrestricted users", () => {
    expect(render(requestFor(null)).sql).toBe("true");
  });

  it("hides every rack from a restricted user with an empty scope", () => {
    expect(render(requestFor([])).sql).toBe("false");
  });

  it("requires an in-scope device inside the rack", () => {
    const query = render(requestFor(["d1", "d2"]));
    expect(query.sql).toContain("exists (select 1 from rack_units ru_scope");
    expect(query.sql).toContain("ru_scope.rack_id = \"racks\".\"id\"");
    expect(query.params).toEqual(["d1", "d2"]);
  });

  it("keeps only racks that hold an in-scope device", async () => {
    const { db } = fakeDb([{ rackId: "rack-a" }]);
    const visible = await visibleRackIds(db, requestFor(["d1"], db), ["rack-a", "rack-b", "rack-a"]);
    expect([...visible]).toEqual(["rack-a"]);
  });

  it("never queries for an empty scope and returns nothing", async () => {
    const { db, calls } = fakeDb([{ rackId: "rack-a" }]);
    expect((await visibleRackIds(db, requestFor([], db), ["rack-a"])).size).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("returns every rack for unrestricted users without querying", async () => {
    const { db, calls } = fakeDb([]);
    expect([...await visibleRackIds(db, requestFor(null, db), ["rack-a", "rack-b"])]).toEqual(["rack-a", "rack-b"]);
    expect(calls).toHaveLength(0);
  });

  it("answers 404 for a rack the user cannot see", async () => {
    const { db } = fakeDb([]);
    await expect(assertRackVisible(requestFor(["d1"], db), "rack-b")).rejects.toMatchObject({ statusCode: 404, message: "Rack not found" });
  });
});

describe("Restricted scope validation", () => {
  it("rejects a restricted scope without devices or groups", () => {
    expect(() => assertRestrictedScopeNotEmpty("restricted", [], [])).toThrow(EMPTY_RESTRICTED_SCOPE_MESSAGE);
    expect(() => assertRestrictedScopeNotEmpty("restricted", undefined, null)).toThrow(EMPTY_RESTRICTED_SCOPE_MESSAGE);
  });

  it("accepts a restricted scope with a device or a group, and any full scope", () => {
    expect(() => assertRestrictedScopeNotEmpty("restricted", ["d1"], [])).not.toThrow();
    expect(() => assertRestrictedScopeNotEmpty("restricted", [], ["g1"])).not.toThrow();
    expect(() => assertRestrictedScopeNotEmpty("all", [], [])).not.toThrow();
  });
});

describe("Rack list device count", () => {
  const count = (ids: string[] | null) => dialect.sqlToQuery(visibleDeviceCount(requestFor(ids), racks.id));

  it("counts every placed device for unrestricted users", () => {
    expect(count(null).sql).toContain("ru.device_id is not null");
  });

  it("counts only in-scope devices for restricted users", () => {
    const query = count(["d1", "d2"]);
    expect(query.sql).toContain("ru.device_id in");
    expect(query.params).toEqual(["d1", "d2"]);
  });

  it("counts nothing for an empty scope", () => {
    expect(count([]).sql).toBe("0");
  });
});
