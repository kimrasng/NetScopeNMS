import { createRequire } from 'node:module';
import { writeFile, mkdir } from 'node:fs/promises';
const require = createRequire(import.meta.url);
const postgres = require('postgres');

// ─── Configuration ───────────────────────────────────
// Mock mode (default): scripts/mock-services.mjs must be running (AI_MOCK_URL or http://127.0.0.1:$MOCK_PORT).
// Real mode: AI_TEST_REAL=openai|claude|gemini with the key in the env var named by AI_TEST_REAL_KEY_ENV
// (default OPENAI_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY); optional AI_TEST_REAL_MODEL and AI_TEST_REAL_BASE_URL.
if (!process.env.TEST_DATABASE_URL) throw new Error('Provide a disposable TEST_DATABASE_URL');
const base = process.env.TEST_API_URL ?? 'http://127.0.0.1:4000';
if (!['127.0.0.1', 'localhost'].includes(new URL(process.env.TEST_DATABASE_URL).hostname) || !['127.0.0.1', 'localhost'].includes(new URL(base).hostname)) throw new Error('AI regression requires a local disposable QA stack');
const out = process.env.TEST_OUTPUT_DIR ?? '/tmp/netpulse-integration';
const mockUrl = (process.env.AI_MOCK_URL ?? `http://127.0.0.1:${process.env.MOCK_PORT ?? 14567}`).replace(/\/+$/, '');
const realType = process.env.AI_TEST_REAL || '';
const realKeyEnv = process.env.AI_TEST_REAL_KEY_ENV || { openai: 'OPENAI_API_KEY', claude: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY' }[realType];
const realKey = realType ? process.env[realKeyEnv ?? ''] : undefined;
if (realType && !['openai', 'claude', 'gemini'].includes(realType)) throw new Error('AI_TEST_REAL must be openai, claude or gemini');
if (realType && !realKey) throw new Error(`Set ${realKeyEnv} to run against a real ${realType} provider`);

const adminEmail = process.env.TEST_ADMIN_EMAIL ?? 'qa-admin@example.test';
const password = process.env.TEST_ADMIN_PASSWORD ?? 'QA-local-2026!';
const restrictedEmail = 'ai-test-restricted@example.test';
const names = { a: 'AI-Test-SW-A', b: 'AI-Test-SW-B', rack: 'AI-Test Rack', site: 'AI-Test Site', room: 'R1', incident: 'AI-Test incident' };
const locationPattern = /Rack AI-Test Rack, U10[–-]U11/;

const db = postgres(process.env.TEST_DATABASE_URL);
const results = [];
const secrets = [realKey].filter(Boolean);
const scrub = value => secrets.reduce((text, secret) => text.split(secret).join('[REDACTED]'), String(value));

async function request(path, method = 'GET', body, token) {
  const response = await fetch(base + path, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await response.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data };
}
function check(name, passed, detail) {
  results.push({ name, passed: Boolean(passed), ...(detail !== undefined ? { detail: scrub(JSON.stringify(detail)) } : {}) });
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name}`);
  return Boolean(passed);
}
async function mockRequests() { return (await (await fetch(`${mockUrl}/__ai/requests`)).json()).requests; }
async function mockReset() { await fetch(`${mockUrl}/__ai/reset`, { method: 'POST' }); }

// ─── Seed (idempotent, tagged "AI-Test") ─────────────
async function login(email) {
  const response = await request('/api/auth/login', 'POST', { email, password });
  return response.status === 200 ? response.data.token : undefined;
}
async function adminToken() {
  const existing = await login(adminEmail);
  if (existing) return existing;
  const status = await request('/api/setup/status');
  if (!status.data.needsSetup) throw new Error(`Cannot sign in as ${adminEmail}; run yarn test:integration first or set TEST_ADMIN_EMAIL/TEST_ADMIN_PASSWORD`);
  const init = await request('/api/setup/init', 'POST', { email: adminEmail, password, name: 'QA Administrator', siteName: 'NetPulse QA' });
  if (init.status !== 201) throw new Error('Initial setup failed');
  return init.data.token;
}
async function ensureDevice(admin, name, ip) {
  let [row] = await db`select id from devices where name = ${name}`;
  if (!row) {
    const created = await request('/api/devices', 'POST', { name, ip, type: 'switch', pollingEnabled: false }, admin);
    if (created.status !== 201) throw new Error(`Device ${name} not created (${created.status})`);
    row = created.data;
  }
  await db`update devices set status = 'up' where id = ${row.id}`;
  return row.id;
}
async function ensureRackUnit(admin, rackId, deviceId, startUnit, heightUnits) {
  const [existing] = await db`select id from rack_units where device_id = ${deviceId}`;
  if (existing) return existing.id;
  const created = await request(`/api/racks/${rackId}/units`, 'POST', { kind: 'device', deviceId, startUnit, heightUnits }, admin);
  if (created.status !== 201) throw new Error(`Rack placement failed (${created.status}): ${JSON.stringify(created.data)}`);
  return created.data.id;
}
async function ensurePort(admin, deviceId, name) {
  const [existing] = await db`select id from device_ports where device_id = ${deviceId} and name = ${name}`;
  if (existing) return existing.id;
  const created = await request('/api/cables/ports', 'POST', { deviceId, name }, admin);
  if (created.status !== 201) throw new Error(`Port ${name} not created (${created.status})`);
  return created.data.id;
}
async function seed(admin) {
  const a = await ensureDevice(admin, names.a, '192.0.2.201');
  const b = await ensureDevice(admin, names.b, '192.0.2.202');
  let [rack] = await db`select id from racks where name = ${names.rack}`;
  if (!rack) {
    const created = await request('/api/racks', 'POST', { name: names.rack, site: names.site, room: names.room, totalUnits: 42 }, admin);
    if (created.status !== 201) throw new Error(`Rack not created (${created.status})`);
    rack = created.data;
  }
  await ensureRackUnit(admin, rack.id, a, 10, 2);
  await ensureRackUnit(admin, rack.id, b, 20, 1);
  const portA = await ensurePort(admin, a, 'Gi1/0/1');
  const portB = await ensurePort(admin, b, 'Gi1/0/1');
  const [cable] = await db`select id from cables where status = 'confirmed' and ((port_a_id = ${portA} and port_b_id = ${portB}) or (port_a_id = ${portB} and port_b_id = ${portA}))`;
  if (!cable) {
    const created = await request('/api/cables', 'POST', { portAId: portA, portBId: portB }, admin);
    if (created.status !== 201) throw new Error(`Cable not created (${created.status}): ${JSON.stringify(created.data)}`);
  }
  let [incident] = await db`select id from incidents where device_id = ${a} and title = ${names.incident}`;
  if (!incident) [incident] = await db`insert into incidents (device_id, severity, status, title) values (${a}, 'high', 'problem', ${names.incident}) returning id`;

  let [user] = await db`select id from users where email = ${restrictedEmail}`;
  if (!user) {
    const invitation = await request('/api/setup/invite', 'POST', { email: restrictedEmail, role: 'operator', scope: 'restricted', allowedDeviceIds: [a], allowedGroupIds: [] }, admin);
    const accepted = await request('/api/setup/invite/accept', 'POST', { token: invitation.data.invitation.token, email: restrictedEmail, password, name: 'AI Test Restricted' });
    if (accepted.status !== 201) throw new Error(`Restricted user not created (${accepted.status})`);
  } else {
    await request(`/api/setup/users/${user.id}`, 'PUT', { enabled: true, role: 'operator', scope: 'restricted', allowedDeviceIds: [a], allowedGroupIds: [] }, admin);
  }
  const restricted = await login(restrictedEmail);
  if (!restricted) throw new Error('Restricted user cannot sign in');
  return { a, b, incidentId: incident.id, restricted };
}

// ─── Provider helpers ────────────────────────────────
async function removeTestProviders(admin) {
  const list = await request('/api/ai/providers', 'GET', undefined, admin);
  for (const provider of Array.isArray(list.data) ? list.data : []) if (provider.name.startsWith('AI-Test ')) await request(`/api/ai/providers/${provider.id}`, 'DELETE', undefined, admin);
}
async function addProvider(admin, body) {
  const created = await request('/api/ai/providers', 'POST', { enabled: true, isDefault: true, ...body }, admin);
  if (created.status !== 201) throw new Error(`Provider ${body.name} not created (${created.status}): ${scrub(JSON.stringify(created.data))}`);
  return created.data.id;
}

const promptsOf = (requests, marker) => requests.filter(item => item.system.includes(marker) || item.user.includes(marker));

async function runMockCase(admin, seeded, scenario) {
  const label = scenario.label;
  await mockReset();
  const providerId = await addProvider(admin, { name: `AI-Test ${label}`, type: scenario.type, apiKey: `ai-test-secret-${scenario.type}`, model: scenario.model, baseUrl: scenario.baseUrl });
  const expectAuth = (item, prefix) => check(`${prefix}: ${scenario.expectedPath} with ${scenario.auth}`, item && item.path === scenario.expectedPath && item.authScheme === scenario.auth && (scenario.type !== 'claude' || item.anthropicVersion === '2023-06-01') && (!scenario.model || item.model === scenario.model), item && { path: item.path, authScheme: item.authScheme, model: item.model });

  const tested = await request(`/api/ai/providers/${providerId}/test`, 'POST', undefined, admin);
  check(`${label}: provider test succeeds`, tested.status === 200 && tested.data.ok === true, tested.data);
  expectAuth((await mockRequests()).at(-1), `${label}: test request`);

  for (const [who, token] of [['admin', admin], ['restricted', seeded.restricted]]) {
    const restricted = who === 'restricted';
    await mockReset();
    const verify = (prefix, items) => {
      const item = items.at(-1);
      expectAuth(item, `${label}/${who}: ${prefix}`);
      const text = item?.text ?? '';
      check(`${label}/${who}: ${prefix} prompt has rack location of ${names.a}`, locationPattern.test(text), { found: Boolean(item) });
      if (restricted) {
        check(`${label}/${who}: ${prefix} prompt hides out-of-scope ${names.b}`, item && !text.includes(names.b) && text.includes('restricted device'), { found: Boolean(item) });
      } else {
        check(`${label}/${who}: ${prefix} prompt has cabled peer ${names.b} and its location`, text.includes(`${names.b} Gi1/0/1`) && /Rack AI-Test Rack U20/.test(text), { found: Boolean(item) });
      }
    };

    const query = await request('/api/ai/query', 'POST', { query: `Where is ${names.a} racked and what is it cabled to?` }, token);
    check(`${label}/${who}: /api/ai/query returns validated SQL data`, query.status === 200 && query.data.type === 'data' && Array.isArray(query.data.data), { status: query.status });
    verify('query', promptsOf(await mockRequests(), 'database expert'));

    await mockReset();
    const chat = await request('/api/ai/chat', 'POST', { message: `What should I check on ${names.a}?`, incidentId: seeded.incidentId }, token);
    check(`${label}/${who}: /api/ai/chat answers`, chat.status === 200 && typeof chat.data.response === 'string' && chat.data.response.includes('OK'), { status: chat.status });
    verify('chat', promptsOf(await mockRequests(), 'incident analysis assistant'));

    await mockReset();
    const rca = await request(`/api/ai/rca/${seeded.incidentId}`, 'POST', undefined, token);
    check(`${label}/${who}: /api/ai/rca returns analysis`, rca.status === 200 && rca.data.rca?.summary === 'QA RCA from local provider', { status: rca.status });
    verify('rca', promptsOf(await mockRequests(), 'root cause analysis'));
  }
  await request(`/api/ai/providers/${providerId}`, 'DELETE', undefined, admin);
}

async function runMockFailureCases(admin) {
  const unreachable = await addProvider(admin, { name: 'AI-Test unreachable openai', type: 'openai', apiKey: 'ai-test-secret-unreachable', baseUrl: 'http://127.0.0.1:1/v1?key=leak-me&api-version=1' });
  const openai = await request(`/api/ai/providers/${unreachable}/test`, 'POST', undefined, admin);
  check('Failed test shows the resolved URL without secret query params', openai.status === 502 && openai.data.error.includes('(endpoint: http://127.0.0.1:1/v1/chat/completions?api-version=1)') && !JSON.stringify(openai.data).includes('leak-me') && !JSON.stringify(openai.data).includes('ai-test-secret-unreachable'), openai.data);
  const closed = await addProvider(admin, { name: 'AI-Test closed port', type: 'openai', apiKey: 'ai-test-secret-unreachable', baseUrl: `http://127.0.0.1:${Number(new URL(mockUrl).port) + 1}/v1`, isDefault: false });
  const closedResult = await request(`/api/ai/providers/${closed}/test`, 'POST', undefined, admin);
  check('Failed test explains the connection error', closedResult.status === 502 && closedResult.data.error.startsWith('OpenAI request failed: connection refused (ECONNREFUSED)'), closedResult.data);
  const withCredentials = await request('/api/ai/providers', 'POST', { name: 'AI-Test credentials url', type: 'openai', apiKey: 'ai-test-secret-unreachable', baseUrl: 'http://opuser:oppass@127.0.0.1:1/v1', enabled: true, isDefault: false }, admin);
  check('Base URL with embedded credentials is rejected without echoing them', withCredentials.status === 400 && JSON.stringify(withCredentials.data).includes('Remove the user name and password') && !JSON.stringify(withCredentials.data).includes('oppass'), withCredentials.data);
  const claude = await addProvider(admin, { name: 'AI-Test unreachable claude', type: 'claude', apiKey: 'ai-test-secret-unreachable', baseUrl: 'http://127.0.0.1:1', isDefault: false });
  const claudeResult = await request(`/api/ai/providers/${claude}/test`, 'POST', undefined, admin);
  check('Failed Claude test shows /v1/messages on the custom host', claudeResult.status === 502 && claudeResult.data.endpoint === 'http://127.0.0.1:1/v1/messages', claudeResult.data);
  const gemini = await addProvider(admin, { name: 'AI-Test unreachable gemini', type: 'gemini', apiKey: 'ai-test-secret-unreachable', model: 'gemini-2.0-flash', baseUrl: 'http://127.0.0.1:1', isDefault: false });
  const geminiResult = await request(`/api/ai/providers/${gemini}/test`, 'POST', undefined, admin);
  check('Failed Gemini test shows the versioned generateContent URL', geminiResult.status === 502 && geminiResult.data.endpoint === 'http://127.0.0.1:1/v1beta/models/gemini-2.0-flash:generateContent', geminiResult.data);
}

async function runRealCase(admin, seeded) {
  const model = process.env.AI_TEST_REAL_MODEL || undefined;
  const providerId = await addProvider(admin, { name: `AI-Test real ${realType}`, type: realType, apiKey: realKey, model, baseUrl: process.env.AI_TEST_REAL_BASE_URL || undefined });
  const tested = await request(`/api/ai/providers/${providerId}/test`, 'POST', undefined, admin);
  check(`real ${realType}: provider test succeeds`, tested.status === 200 && tested.data.ok === true, tested.data);
  const query = await request('/api/ai/query', 'POST', { query: `Where is ${names.a} racked?` }, admin);
  check(`real ${realType}: /api/ai/query answers`, query.status === 200 && (query.data.type === 'data' || typeof query.data.answer === 'string'), { status: query.status, type: query.data?.type });
  const chat = await request('/api/ai/chat', 'POST', { message: `What should I check on ${names.a}?`, incidentId: seeded.incidentId }, admin);
  check(`real ${realType}: /api/ai/chat answers`, chat.status === 200 && typeof chat.data.response === 'string' && chat.data.response.length > 0, { status: chat.status });
  const rca = await request(`/api/ai/rca/${seeded.incidentId}`, 'POST', undefined, admin);
  check(`real ${realType}: /api/ai/rca returns analysis`, rca.status === 200 && typeof rca.data.rca?.summary === 'string', { status: rca.status });
  await request(`/api/ai/providers/${providerId}`, 'DELETE', undefined, admin);
}

// ─── Run ─────────────────────────────────────────────
let admin;
let previousDefault;
try {
  admin = await adminToken();
  if (!realType) {
    try { await mockRequests(); } catch { throw new Error(`Mock AI service is not reachable at ${mockUrl}; start scripts/mock-services.mjs`); }
  }
  const providers = await request('/api/ai/providers', 'GET', undefined, admin);
  previousDefault = (Array.isArray(providers.data) ? providers.data : []).find(item => item.isDefault && !item.name.startsWith('AI-Test '))?.id;
  await removeTestProviders(admin);
  const seeded = await seed(admin);
  check('Seeded placed and cabled devices, incident and restricted user', seeded.a && seeded.b && seeded.incidentId && seeded.restricted);

  if (realType) await runRealCase(admin, seeded);
  else {
    const scenarios = [
      { label: 'openai bare base', type: 'openai', model: 'gpt-4o', baseUrl: `${mockUrl}/v1`, expectedPath: '/v1/chat/completions', auth: 'authorization-bearer' },
      { label: 'openai full endpoint', type: 'openai', model: 'gpt-4o', baseUrl: `${mockUrl}/v1/chat/completions`, expectedPath: '/v1/chat/completions', auth: 'authorization-bearer' },
      { label: 'claude host base', type: 'claude', model: 'claude-sonnet-4-20250514', baseUrl: mockUrl, expectedPath: '/v1/messages', auth: 'x-api-key' },
      { label: 'gemini host base', type: 'gemini', model: 'gemini-2.0-flash', baseUrl: mockUrl, expectedPath: '/v1beta/models/gemini-2.0-flash:generateContent', auth: 'x-goog-api-key' },
    ];
    for (const scenario of scenarios) await runMockCase(admin, seeded, scenario);
    await runMockFailureCases(admin);
  }
} catch (error) {
  check(error instanceof Error ? error.message : 'Unexpected AI regression failure', false);
} finally {
  try {
    if (admin) {
      await removeTestProviders(admin);
      if (previousDefault) await request(`/api/ai/providers/${previousDefault}`, 'PUT', { isDefault: true }, admin);
    }
  } catch { /* cleanup is best effort */ }
  await db.end();
  await mkdir(out, { recursive: true });
  const summary = { generatedAt: new Date().toISOString(), mode: realType ? `real:${realType}` : 'mock', results, passed: results.filter(result => result.passed).length, failed: results.filter(result => !result.passed).length };
  await writeFile(out + '/ai-results.json', JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ passed: summary.passed, failed: summary.failed }));
  process.exitCode = summary.failed ? 1 : 0;
}
