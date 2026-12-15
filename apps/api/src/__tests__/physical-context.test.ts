import { describe, it, expect } from "vitest";
import { formatPhysicalContext, resolvePhysicalContext, type PhysicalData, type DeviceContext } from "../services/physical-context.js";
import { matchDeviceNames, validateReadQuery } from "../services/ai.js";

const data: PhysicalData = {
  devices: [
    { id: "srv", name: "web-srv-01", type: "server", status: "up", location: null },
    { id: "sw", name: "core-sw-01", type: "switch", status: "down", location: null },
    { id: "srv2", name: "db-srv-01", type: "server", status: "up", location: null },
    { id: "secret", name: "hidden-fw-01", type: "firewall", status: "up", location: null },
    { id: "loose", name: "lab-box", type: "other", status: "up", location: "Lab shelf 2" },
  ],
  racks: [{ id: "r1", name: "A3", site: "Seoul DC", room: "Room 2" }],
  units: [
    { id: "u-srv", rackId: "r1", deviceId: "srv", kind: "device", label: null, startUnit: 12, heightUnits: 2, face: "front" },
    { id: "u-sw", rackId: "r1", deviceId: "sw", kind: "device", label: null, startUnit: 21, heightUnits: 1, face: "front" },
    { id: "u-srv2", rackId: "r1", deviceId: "srv2", kind: "device", label: null, startUnit: 5, heightUnits: 1, face: "front" },
    { id: "u-secret", rackId: "r1", deviceId: "secret", kind: "device", label: null, startUnit: 30, heightUnits: 1, face: "front" },
    { id: "u-pp", rackId: "r1", deviceId: null, kind: "patch_panel", label: "PP-A3-1", startUnit: 40, heightUnits: 1, face: "front" },
  ],
  ports: [
    { id: "srv-eth0", name: "eth0", deviceId: "srv", rackUnitId: null, pairedPortId: null },
    { id: "srv-eth1", name: "eth1", deviceId: "srv", rackUnitId: null, pairedPortId: null },
    { id: "srv-eth2", name: "eth2", deviceId: "srv", rackUnitId: null, pairedPortId: null },
    { id: "pp-1f", name: "1F", deviceId: null, rackUnitId: "u-pp", pairedPortId: "pp-1r" },
    { id: "pp-1r", name: "1R", deviceId: null, rackUnitId: "u-pp", pairedPortId: "pp-1f" },
    { id: "pp-2f", name: "2F", deviceId: null, rackUnitId: "u-pp", pairedPortId: "pp-2r" },
    { id: "pp-2r", name: "2R", deviceId: null, rackUnitId: "u-pp", pairedPortId: "pp-2f" },
    { id: "sw-gi1", name: "Gi1/0/1", deviceId: "sw", rackUnitId: null, pairedPortId: null },
    { id: "fw-p1", name: "port1", deviceId: "secret", rackUnitId: null, pairedPortId: null },
  ],
  cables: [
    { id: "c1", portAId: "srv-eth0", portBId: "pp-1f" },
    { id: "c2", portAId: "pp-1r", portBId: "sw-gi1" },
    { id: "c3", portAId: "srv-eth2", portBId: "pp-2f" },
  ],
};

const all = null;
const format = (targets: string[], visible: ReadonlySet<string> | null = all, limits?: Parameters<typeof formatPhysicalContext>[1]) =>
  formatPhysicalContext(resolvePhysicalContext(data, targets, visible), limits);

describe("Physical context formatting", () => {
  it("describes location, patch panel path and same-rack neighbours", () => {
    const text = format(["srv"]);
    expect(text).toContain("web-srv-01 (server): Seoul DC · Room 2 · Rack A3, U12–U13 (front)");
    expect(text).toContain("eth0 → via patch panel PP-A3-1 (1F→1R) → core-sw-01 Gi1/0/1 [down] (Rack A3 U21)");
    expect(text).toContain("eth1 → unconnected");
    expect(text).toContain("eth2 → via patch panel PP-A3-1 (2F→2R) → unconnected");
    expect(text).toContain("Same-rack devices: core-sw-01 [down], db-srv-01, hidden-fw-01");
  });

  it("falls back to the free-text location and omits devices with nothing known", () => {
    expect(format(["loose"])).toBe("lab-box (other): Lab shelf 2");
    expect(format(["unknown-id"])).toBe("");
    expect(formatPhysicalContext({ devices: [] })).toBe("");
    const bare: DeviceContext = { name: "x", type: "other", ports: [{ name: "p1", via: [], far: { kind: "unconnected" } }], neighbors: [] };
    expect(formatPhysicalContext({ devices: [bare] })).toBe("");
  });

  it("is deterministic regardless of row order", () => {
    const shuffled: PhysicalData = { ...data, units: [...data.units].reverse(), ports: [...data.ports].reverse() };
    expect(formatPhysicalContext(resolvePhysicalContext(shuffled, ["srv"], all))).toBe(format(["srv"]));
  });

  it("caps ports, neighbours and devices with +N more", () => {
    const text = format(["srv"], all, { maxDevices: 1, maxPortsPerDevice: 1, maxNeighbors: 1 });
    expect(text).toContain("(+2 more)");
    expect(text.match(/\(\+\d+ more\)/g)).toHaveLength(2);
    const many = format(["srv", "sw", "srv2"], all, { maxDevices: 2, maxPortsPerDevice: 6, maxNeighbors: 8 });
    expect(many.split("\n")).toHaveLength(3);
    expect(many.endsWith("(+1 more devices)")).toBe(true);
  });
});

describe("Physical context scope masking", () => {
  it("masks far-end devices the user cannot access", () => {
    const text = format(["srv"], new Set(["srv", "srv2"]));
    expect(text).toContain("eth0 → via patch panel PP-A3-1 (1F→1R) → restricted device");
    for (const leaked of ["core-sw-01", "Gi1/0/1", "U21", "hidden-fw-01", "U30"]) expect(text).not.toContain(leaked);
    expect(text).toContain("Same-rack devices: db-srv-01");
  });

  it("drops restricted rack neighbours and never describes restricted targets", () => {
    const visible = new Set(["srv"]);
    expect(format(["srv"], visible)).not.toContain("Same-rack");
    expect(format(["sw", "secret"], visible)).toBe("");
  });

  it("denies everything for an empty scope", () => {
    expect(format(["srv", "sw"], new Set())).toBe("");
  });

  it("masks a restricted device cabled directly", () => {
    const direct: PhysicalData = { ...data, cables: [{ id: "c9", portAId: "srv-eth1", portBId: "fw-p1" }] };
    const text = formatPhysicalContext(resolvePhysicalContext(direct, ["srv"], new Set(["srv"])));
    expect(text).toContain("eth1 → restricted device");
    expect(text).not.toContain("port1");
  });
});

describe("AI device mention matching", () => {
  const candidates = [{ id: "1", name: "sw-1" }, { id: "10", name: "sw-10" }, { id: "2", name: "web.srv" }];
  it("matches whole names case-insensitively", () => expect(matchDeviceNames("What is wrong with SW-10?", candidates)).toEqual(["10"]));
  it("does not match inside longer identifiers", () => expect(matchDeviceNames("answer about sw-100 and awesome.srv", candidates)).toEqual([]));
  it("escapes regex characters and caps results", () => {
    expect(matchDeviceNames("check web.srv", candidates)).toEqual(["2"]);
    expect(matchDeviceNames("webXsrv", candidates)).toEqual([]);
    expect(matchDeviceNames("sw-1 sw-10 web.srv", candidates, 2)).toHaveLength(2);
  });
});

describe("AI read query allowlist for rack and cable tables", () => {
  it.each(["racks", "rack_units", "device_ports", "cables"])("accepts selects on %s", table => {
    expect(validateReadQuery(`SELECT * FROM ${table}`).toLowerCase()).toContain(table);
  });
  it("accepts rack membership joins", () => {
    expect(() => validateReadQuery("SELECT d.name FROM devices d JOIN rack_units u ON u.device_id = d.id JOIN racks r ON r.id = u.rack_id WHERE r.name = 'A3'")).not.toThrow();
  });
  it.each(["SELECT * FROM public.cables", "SELECT * FROM rack_units, users", "SELECT * FROM pg_catalog.pg_class", "SELECT * FROM cable_suggestions", "SELECT * FROM information_schema.tables"])("still rejects %s", query => {
    expect(() => validateReadQuery(query)).toThrow();
  });
});
