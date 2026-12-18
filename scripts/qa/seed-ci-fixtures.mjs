import postgres from "postgres";

const apiUrl = process.env.TEST_API_URL ?? "http://127.0.0.1:4000";
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");

const login = await fetch(`${apiUrl}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "qa-admin@example.test", password: "QA-local-2026!" }) });
if (!login.ok) throw new Error(`QA administrator login failed: ${login.status}`);
const { token } = await login.json();
const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

const found = await (await fetch(`${apiUrl}/api/devices?search=QA-Cisco`, { headers })).json();
let device = found.data.find(item => item.name === "QA-Cisco");
if (!device) {
  const created = await fetch(`${apiUrl}/api/devices`, { method: "POST", headers, body: JSON.stringify({ name: "QA-Cisco", ip: "172.28.240.11", type: "switch", snmpVersion: "v2c", snmpCommunity: "public", pollingEnabled: false, location: "QA lab" }) });
  if (!created.ok) throw new Error(`Device creation failed: ${created.status} ${await created.text()}`);
  device = await created.json();
}

const sql = postgres(databaseUrl);
const call = async (path, method = "GET", body, expected = [200, 201]) => {
  const response = await fetch(`${apiUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!expected.includes(response.status)) throw new Error(`${method} ${path} failed: ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
};
try {
  for (let index = 1; index <= 8; index += 1) {
    await sql`INSERT INTO interfaces (device_id, if_index, name, speed, status, admin_status) VALUES (${device.id}, ${index}, ${`GigabitEthernet1/0/${index}`}, 1000000000, 'up', 'up') ON CONFLICT (device_id, if_index) DO NOTHING`;
  }

  // ─── Group-scope fixtures ───────────────────────────
  const groups = (await call("/api/device-groups?limit=200")).data;
  const ensureGroup = async name => groups.find(item => item.name === name) ?? call("/api/device-groups", "POST", { name });
  const groupIn = await ensureGroup("QA Group In");
  const groupOut = await ensureGroup("QA Group Out");
  const ensureDevice = async (name, ip, groupId) => {
    const found = (await call(`/api/devices?search=${encodeURIComponent(name)}`)).data.find(item => item.name === name);
    return found ?? call("/api/devices", "POST", { name, ip, type: "switch", snmpVersion: "v2c", snmpCommunity: "public", pollingEnabled: false, location: "QA scope lab", groupId });
  };
  const in1 = await ensureDevice("QA-Scope-In-1", "172.28.241.11", groupIn.id);
  const in2 = await ensureDevice("QA-Scope-In-2", "172.28.241.12", groupIn.id);
  const out1 = await ensureDevice("QA-Scope-Out-1", "172.28.242.21", groupOut.id);
  const out2 = await ensureDevice("QA-Scope-Out-2", "172.28.242.22", groupOut.id);

  const rackName = "QA Scope Rack";
  let rack = (await call("/api/racks")).data.find(item => item.name === rackName);
  if (!rack) rack = await call("/api/racks", "POST", { name: rackName, site: "QA", room: "Scope", totalUnits: 42 });
  let units = (await call(`/api/racks/${rack.id}`)).units;
  const ensureUnit = async (match, body) => {
    const existing = units.find(match);
    if (existing) return existing;
    const created = await call(`/api/racks/${rack.id}/units`, "POST", body);
    units = [...units, created];
    return created;
  };
  const place = (target, startUnit) => ensureUnit(unit => unit.deviceId === target.id, { kind: "device", deviceId: target.id, startUnit, heightUnits: 1, face: "front" });
  await place(in1, 40); await place(out1, 38); await place(in2, 34); await place(out2, 32);
  const panel = await ensureUnit(unit => unit.kind === "patch_panel" && unit.label === "QA-Scope-Panel", { kind: "patch_panel", label: "QA-Scope-Panel", startUnit: 36, heightUnits: 1, face: "both" });
  await call(`/api/racks/units/${panel.id}/patch-panel-ports`, "POST", { count: 2 }, [201, 409]);

  const portsOf = async query => (await call(`/api/cables/ports?${query}`)).data;
  const ensurePorts = async (target, names) => {
    const existing = new Set((await portsOf(`deviceId=${target.id}`)).map(port => port.name));
    for (const name of names) if (!existing.has(name)) await call("/api/cables/ports", "POST", { deviceId: target.id, name });
    return new Map((await portsOf(`deviceId=${target.id}`)).map(port => [port.name, port.id]));
  };
  const p1 = await ensurePorts(in1, ["Gi1", "Gi2", "Gi3", "Gi4"]);
  const p2 = await ensurePorts(in2, ["Gi1", "Gi2", "Gi3"]);
  const o1 = await ensurePorts(out1, ["Gi1", "Gi2", "Gi3"]);
  const o2 = await ensurePorts(out2, ["Gi1"]);
  const pp = new Map((await portsOf(`rackUnitId=${panel.id}`)).map(port => [port.name, port.id]));

  const connect = (portAId, portBId) => call("/api/cables", "POST", { portAId, portBId, cableType: "Cat6" }, [201, 409]);
  await connect(p1.get("Gi1"), p2.get("Gi1"));
  await connect(p1.get("Gi2"), pp.get("1F"));
  await connect(pp.get("1R"), o1.get("Gi1"));
  await connect(p2.get("Gi2"), o1.get("Gi2"));
  await connect(o1.get("Gi3"), o2.get("Gi1"));

  await sql`INSERT INTO topology_edges (source_device_id, target_device_id, source_port, local_port, remote_port, discovery_method, last_seen_at)
    VALUES (${in2.id}, ${in1.id}, 'Gi2', 'Gi2', 'Gi3', 'lldp', now()), (${in2.id}, ${in1.id}, 'Gi3', 'Gi3', 'Gi4', 'lldp', now())
    ON CONFLICT (source_device_id, target_device_id, source_port) DO UPDATE SET local_port = excluded.local_port, remote_port = excluded.remote_port, discovery_method = 'lldp', last_seen_at = now()`;
  await call("/api/cables/suggestions/generate", "POST", {});

  const accountLogin = await fetch(`${apiUrl}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "qa-group@example.test", password: "QA-local-2026!" }) });
  if (!accountLogin.ok) {
    const invited = await call("/api/setup/invite", "POST", { email: "qa-group@example.test", role: "operator", scope: "restricted", allowedDeviceIds: [], allowedGroupIds: [groupIn.id] });
    await call("/api/setup/invite/accept", "POST", { token: invited.invitation.token, email: "qa-group@example.test", password: "QA-local-2026!", name: "QA Group Operator" }, [201]);
  }
} finally {
  await sql.end();
}
console.log(`Seeded QA-Cisco fixture (${device.id}) and group-scope fixtures`);
