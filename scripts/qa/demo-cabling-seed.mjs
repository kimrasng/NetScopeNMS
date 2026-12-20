import postgres from "postgres";

// Small, idempotent demo fixtures for the cabling usability features and the
// rack-grouped topology view. Non-production: it only touches clearly tagged
// "QA-Demo" fixtures inside the local QA lab. Never run it against a shared
// or production database.
const apiUrl = process.env.TEST_API_URL ?? "http://127.0.0.1:4000";
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
if (!["localhost", "127.0.0.1"].includes(new URL(apiUrl).hostname) || !databaseUrl.includes("/netpulse_qa")) throw new Error("QA lab services required");

const login = await fetch(`${apiUrl}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "qa-admin@example.test", password: "QA-local-2026!" }) });
if (!login.ok) throw new Error(`QA administrator login failed: ${login.status}`);
const { token } = await login.json();
const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

const call = async (path, method = "GET", body) => {
  const response = await fetch(`${apiUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (response.status !== 200 && response.status !== 201) throw new Error(`${method} ${path} failed: ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
};
const sql = postgres(databaseUrl);

try {
  // ─── Racks ──────────────────────────────────────────
  const racks = (await call("/api/racks")).data;
  const ensureRack = async name => racks.find(rack => rack.name === name) ?? call("/api/racks", "POST", { name, site: "QA", room: "Demo", totalUnits: name === "QA Demo Rack-A" ? 42 : 24 });
  const rackA = await ensureRack("QA Demo Rack-A");
  const rackB = await ensureRack("QA Demo Rack-B");

  // ─── Devices: two racks plus one deliberately unplaced device ──
  const demoDevices = [
    { name: "QA-Demo-Core-1", ip: "172.28.243.11", type: "router", rack: rackA.id, startUnit: 40, heightUnits: 2 },
    { name: "QA-Demo-SW-1", ip: "172.28.243.12", type: "switch", rack: rackA.id, startUnit: 20, heightUnits: 1 },
    { name: "QA-Demo-SW-2", ip: "172.28.243.13", type: "switch", rack: rackB.id, startUnit: 20, heightUnits: 1 },
    { name: "QA-Demo-Unplaced-1", ip: "172.28.243.14", type: "switch", rack: null, startUnit: null, heightUnits: null },
  ];
  const devices = {};
  for (const spec of demoDevices) {
    const found = (await call(`/api/devices?search=${encodeURIComponent(spec.name)}`)).data.find(item => item.name === spec.name);
    const device = found ?? (await call("/api/devices", "POST", { name: spec.name, ip: spec.ip, type: spec.type, tags: ["qa-demo-cabling"], snmpVersion: "v2c", snmpCommunity: "public", pollingEnabled: false, location: "QA PR-E demo lab" }));
    devices[spec.name] = device;
    if (spec.rack) {
      const rackDetail = await call(`/api/racks/${spec.rack}`);
      if (!rackDetail.units.some(unit => unit.deviceId === device.id)) {
        await call(`/api/racks/${spec.rack}/units`, "POST", { kind: "device", deviceId: device.id, startUnit: spec.startUnit, heightUnits: spec.heightUnits, face: "front" });
      }
    }
  }
  const core = devices["QA-Demo-Core-1"], sw1 = devices["QA-Demo-SW-1"], sw2 = devices["QA-Demo-SW-2"], unplaced = devices["QA-Demo-Unplaced-1"];

  // ─── Patch panel in Rack-B ──────────────────────────
  const rackBDetail = await call(`/api/racks/${rackB.id}`);
  let panel = rackBDetail.units.find(unit => unit.kind === "patch_panel" && unit.label === "QA-Demo-Panel-B");
  if (!panel) panel = await call(`/api/racks/${rackB.id}/units`, "POST", { kind: "patch_panel", label: "QA-Demo-Panel-B", startUnit: 10, heightUnits: 1, face: "both" });
  // Create the two demo panel ports only when they are missing (rerun-safe).
  const existingPanelPorts = (await call(`/api/cables/ports?rackUnitId=${panel.id}`)).data;
  if (existingPanelPorts.length < 2) {
    const panelPortsResponse = await fetch(`${apiUrl}/api/racks/units/${panel.id}/patch-panel-ports`, { method: "POST", headers, body: JSON.stringify({ count: 2 }) });
    if (panelPortsResponse.status !== 201 && panelPortsResponse.status !== 409) throw new Error(`patch panel ports failed: ${panelPortsResponse.status} ${await panelPortsResponse.text()}`);
  }

  // ─── Ports and cables ───────────────────────────────
  const portsOf = async query => (await call(`/api/cables/ports?${query}`)).data;
  const ensurePorts = async (target, names) => {
    const existing = new Set((await portsOf(`deviceId=${target.id}`)).map(port => port.name));
    for (const name of names) if (!existing.has(name)) await call("/api/cables/ports", "POST", { deviceId: target.id, name });
    return new Map((await portsOf(`deviceId=${target.id}`)).map(port => [port.name, port.id]));
  };
  const pCore = await ensurePorts(core, ["Te1/1"]);
  const pSw1 = await ensurePorts(sw1, ["Gi1/0/1", "Gi1/0/2"]);
  const pSw2 = await ensurePorts(sw2, ["Gi1/0/1", "Gi1/0/2"]);
  const pUnplaced = await ensurePorts(unplaced, ["Gi0/1"]);
  const pp = new Map((await portsOf(`rackUnitId=${panel.id}`)).map(port => [port.name, port.id]));

  const plannedCables = [
    { key: "core-sw1", portAId: pCore.get("Te1/1"), portBId: pSw1.get("Gi1/0/1"), cableType: "Cat6", lengthMeters: 3, color: "blue", labelId: "DEMO-A1", notes: "Uplink to core verified" },
    { key: "sw1-sw2", portAId: pSw1.get("Gi1/0/2"), portBId: pSw2.get("Gi1/0/1"), cableType: "Cat6a", lengthMeters: 15, color: "yellow", labelId: "DEMO-B1", notes: "Inter-rack run" },
    { key: "sw2-panel", portAId: pSw2.get("Gi1/0/2"), portBId: pp.get("1F"), cableType: "Cat6a", lengthMeters: 2, labelId: "DEMO-P1" },
    { key: "panel-unplaced", portAId: pp.get("1R"), portBId: pUnplaced.get("Gi0/1"), cableType: "Cat5e", lengthMeters: 5 },
  ];
  const listCables = async () => (await call("/api/cables?limit=200")).data;
  const cableIds = {};
  for (const plan of plannedCables) {
    const current = await listCables();
    const existing = current.find(cable => (cable.portAId === plan.portAId && cable.portBId === plan.portBId) || (cable.portAId === plan.portBId && cable.portBId === plan.portAId));
    if (existing) { cableIds[plan.key] = existing.id; continue; }
    const { key, ...payload } = plan;
    const created = await call("/api/cables", "POST", payload);
    // A promoted suggestion carries none of the descriptive fields; patch them once.
    await call(`/api/cables/${created.id}`, "PUT", { cableType: plan.cableType, lengthMeters: plan.lengthMeters, color: plan.color ?? null, labelId: plan.labelId ?? null, notes: plan.notes ?? null });
    cableIds[plan.key] = created.id;
  }

  // ─── Grouping examples through the batch notes endpoint ──
  const byId = new Map((await listCables()).map(cable => [cable.id, cable]));
  const wantedGroupNotes = "Demo uplink group — checked PR-E";
  const groupIds = ["core-sw1", "sw1-sw2"].map(key => cableIds[key]).filter(id => byId.has(id) && byId.get(id).notes !== wantedGroupNotes);
  if (groupIds.length) await call("/api/cables/notes/batch", "PUT", { ids: groupIds, notes: wantedGroupNotes });
  const panelCable = byId.get(cableIds["sw2-panel"]);
  if (panelCable && panelCable.notes !== "Patch panel run via 1F/1R") await call(`/api/cables/${panelCable.id}`, "PUT", { notes: "Patch panel run via 1F/1R" });

  // One logical edge so the Both layer shows something once physical links exist.
  await sql`INSERT INTO topology_edges (source_device_id, target_device_id, source_port, discovery_method, last_seen_at)
    VALUES (${sw1.id}, ${core.id}, 'Gi1/0/1', 'lldp', now())
    ON CONFLICT (source_device_id, target_device_id, source_port) DO UPDATE SET discovery_method = 'lldp', last_seen_at = now()`;

  console.log(`Demo fixtures ready: racks ${rackA.id}/${rackB.id}, devices ${Object.keys(devices).length}, cables ${["core-sw1", "sw1-sw2", "sw2-panel", "panel-unplaced"].map(key => cableIds[key]).join(", ")}`);
} finally {
  await sql.end();
}
