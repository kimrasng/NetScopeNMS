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
try {
  for (let index = 1; index <= 8; index += 1) {
    await sql`INSERT INTO interfaces (device_id, if_index, name, speed, status, admin_status) VALUES (${device.id}, ${index}, ${`GigabitEthernet1/0/${index}`}, 1000000000, 'up', 'up') ON CONFLICT (device_id, if_index) DO NOTHING`;
  }
} finally {
  await sql.end();
}
console.log(`Seeded QA-Cisco fixture (${device.id})`);
