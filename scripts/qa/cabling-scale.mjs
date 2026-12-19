import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import postgres from 'postgres';

const project = 'netpulse-cabling-scale';
const api = 'http://127.0.0.1:24000';
const web = 'http://127.0.0.1:23000';
const compose = ['compose', '-p', project, '-f', 'docker-compose.cabling-scale.yml'];
for (const [service, port] of [['postgres', '5432'], ['redis', '6379'], ['api', '4000']]) {
  const id = execFileSync('docker', [...compose, 'ps', '-q', service], { encoding: 'utf8' }).trim();
  assert.ok(id, `Missing disposable Compose service ${service}`);
  const [container] = JSON.parse(execFileSync('docker', ['inspect', id], { encoding: 'utf8' }));
  assert.equal(container.Config.Labels['com.docker.compose.project'], project);
  assert.equal(container.Config.Labels['com.docker.compose.project.working_dir'], process.cwd());
  assert.deepEqual(container.NetworkSettings.Ports[`${port}/tcp`], [{ HostIp: '127.0.0.1', HostPort: { postgres: '25432', redis: '26379', api: '24000' }[service] }]);
}

const [mode, output] = process.argv.slice(2);
assert.ok(['seed', 'api', 'browser', 'plans'].includes(mode));
assert.ok(output, 'Provide an evidence file path');
const sql = postgres('postgresql://netpulse:cabling-scale-disposable@127.0.0.1:25432/netpulse_cabling_scale', { max: 1 });
const credentials = { email: 'qa-admin@example.test', password: 'QA-local-2026!' };
let token;
const results = {};
const save = () => writeFile(resolve(output), JSON.stringify(results, null, 2) + '\n');

async function request(path, body) {
  const start = performance.now();
  const response = await fetch(api + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(45000),
  });
  const text = await response.text();
  const data = JSON.parse(text);
  return { status: response.status, ms: performance.now() - start, bytes: Buffer.byteLength(text), data };
}

async function sample(key, operation, verify, warmup = false) {
  const start = performance.now();
  let observed;
  try {
    const { data, ...result } = await operation();
    observed = { ...result };
    await verify(data, result.status);
    observed.ok = true;
  } catch (error) {
    observed ??= { ms: performance.now() - start };
    observed.ok = false;
    observed.error = error.message.slice(0, 300);
  }
  (results[key] ??= []).push({ ...observed, warmup });
  await save();
  return observed.ok;
}

const pad = (n, width) => `${n}`.padStart(width, '0');
const endpoint = n => [`Scale Device ${pad((n - 1) % 3000 + 1, 4)}`, `Ethernet${Math.ceil(n / 3000)}`];
const csv = {
  placements: ['rack,total_units,start_unit,kind,face,label', ...Array.from({ length: 5000 }, (_, i) =>
    `Scale CSV Rack ${pad(Math.floor(i / 50) + 1, 3)},50,${i % 50 + 1},blank,front,Scale CSV Unit ${i + 1}`)].join('\n'),
  cables: ['a_device,a_port,b_device,b_port,cable_type,label_id', ...Array.from({ length: 5000 }, (_, i) => {
    const n = i + 38001;
    const b = n * 2 + (n % 100 === 1 ? 198 : n % 100 === 0 ? -198 : 0);
    return [...endpoint(n * 2 - 1), ...endpoint(b), 'Cat6', `Scale CSV Cable ${i + 1}`].join(',');
  })].join('\n'),
};

async function validateInventory() {
  const [inventory] = await sql`SELECT
    (SELECT count(*)::int FROM racks) AS racks,
    (SELECT count(*)::int FROM devices) AS devices,
    (SELECT count(*)::int FROM device_ports) AS ports,
    (SELECT count(*)::int FROM device_ports p JOIN device_ports other ON other.id = p.paired_port_id
      WHERE other.paired_port_id = p.id AND other.rack_unit_id = p.rack_unit_id AND other.side <> p.side) AS paired,
    (SELECT count(*)::int FROM cables WHERE status = 'confirmed') AS confirmed,
    (SELECT count(DISTINCT id)::int FROM (SELECT port_a_id AS id FROM cables WHERE status = 'confirmed'
      UNION ALL SELECT port_b_id FROM cables WHERE status = 'confirmed') endpoints) AS occupied,
    (SELECT count(*)::int FROM cables WHERE status <> 'confirmed') AS other_cables,
    (SELECT count(*)::int FROM topology_edges WHERE discovery_method = 'lldp') AS lldp,
    (SELECT count(*)::int FROM cable_suggestion_runs) AS runs`;
  assert.deepEqual({ ...inventory }, { racks: 200, devices: 3000, ports: 100000, paired: 10000, confirmed: 40000, occupied: 80000, other_cables: 0, lldp: 30000, runs: 200 });
  results.inventory = inventory;
  await save();
}

async function cleanupCsv(kind) {
  if (kind === 'placements') await sql`DELETE FROM racks WHERE name LIKE 'Scale CSV Rack %'`;
  else await sql`DELETE FROM cables WHERE label_id LIKE 'Scale CSV Cable %'`;
}

async function verifyCsv(kind) {
  if (kind === 'placements') {
    assert.equal((await sql`SELECT count(*)::int AS count FROM rack_units WHERE label LIKE 'Scale CSV Unit %'`)[0].count, 5000);
    const { data: { data: racks } } = await request('/api/racks');
    const { data: rack } = await request(`/api/racks/${racks.find(rack => rack.name === 'Scale CSV Rack 001').id}`);
    assert.equal(rack.units.length, 50);
    assert.ok(rack.units.some(unit => unit.label === 'Scale CSV Unit 1'));
  } else {
    assert.equal((await sql`SELECT count(*)::int AS count FROM cables WHERE status = 'confirmed' AND label_id LIKE 'Scale CSV Cable %'`)[0].count, 5000);
    const [cable] = await sql`SELECT port_a_id, port_b_id FROM cables WHERE label_id = 'Scale CSV Cable 1'`;
    const trace = await request(`/api/cables/trace/${cable.port_a_id}`);
    assert.equal(trace.data.endPortId, cable.port_b_id);
    assert.equal(trace.data.hops.length, 2);
  }
}

async function measureApi() {
  const [rack] = await sql`SELECT id FROM racks WHERE name = 'Scale Rack 001'`;
  const named = await sql`SELECT label_id, port_a_id, port_b_id FROM cables WHERE label_id IN ('Scale Direct 5001', 'Scale Panel Front 1', 'Scale Panel Rear 1')`;
  const direct = named.find(row => row.label_id === 'Scale Direct 5001');
  const front = named.find(row => row.label_id === 'Scale Panel Front 1');
  const rear = named.find(row => row.label_id === 'Scale Panel Rear 1');
  const reads = [
    ['rackList', '/api/racks', data => { assert.equal(data.data.length, 200); assert.equal(data.data[0].usedUnits, 21); }],
    ['rackDetail', `/api/racks/${rack.id}`, data => { assert.equal(data.units.length, 16); assert.equal(data.units.find(unit => unit.kind === 'patch_panel').portCount, 50); }],
    ['cables', '/api/cables?status=confirmed&limit=50', data => { assert.equal(data.pagination.total, 40000); assert.equal(data.data.length, 50); assert.ok(data.data[0].portA && data.data[0].portB); }],
    ['traceDirect', `/api/cables/trace/${direct.port_a_id}`, data => { assert.equal(data.endPortId, direct.port_b_id); assert.equal(data.hops.length, 2); }],
    ['tracePanel', `/api/cables/trace/${front.port_a_id}`, data => { assert.equal(data.endPortId, rear.port_b_id); assert.equal(data.hops.length, 4); }],
    ['topology', '/api/topology/graph', data => { assert.equal(data.nodes.length, 3000); assert.equal(data.edges.length, 30000); assert.equal(data.placements.length, 3000); assert.equal(data.physicalLinks.length, 35000); }],
  ];
  for (let i = 0; i < 15; i++) {
    for (const [name, path, verify] of reads) await sample(name, () => request(path), (data, status) => { assert.equal(status, 200); verify(data); }, i < 3);
  }
  await sql`CREATE TEMP TABLE scale_saved_runs AS SELECT * FROM cable_suggestion_runs`;
  for (let i = 0; i < 3; i++) {
    try {
      await sample('suggestions', () => request('/api/cables/suggestions/generate', {}), async (data, status) => {
        assert.equal(status, 201);
        assert.equal(data.edges, 30000);
        assert.equal(data.created, 3000);
        assert.equal(data.conflicts.length, 3000);
        assert.equal(data.unmatched.length, 3000);
        assert.equal(data.confirmedViaPanel, 5000);
        const run = await request(`/api/cables/suggestion-runs/${data.runId}`);
        assert.equal(run.data.created, data.created);
        assert.equal((await sql`SELECT count(*)::int AS count FROM cables WHERE status = 'suggested'`)[0].count, 3000);
      });
    } finally {
      await sql.begin(async tx => {
        await tx`SELECT pg_advisory_xact_lock(7203150001)`;
        await tx`DELETE FROM cables WHERE status = 'suggested'`;
        await tx`DELETE FROM cable_suggestion_runs`;
        await tx`INSERT INTO cable_suggestion_runs SELECT * FROM scale_saved_runs`;
      });
    }
    for (const [kind, text] of Object.entries(csv)) {
      try {
        await sample(`${kind}Preview`, () => request('/api/rack-import/preview', { kind, csv: text }), (data, status) => {
          assert.equal(status, 200);
          assert.deepEqual(data.summary, { total: 5000, create: 5000, skip: 0, error: 0 });
        });
        await sample(`${kind}Commit`, () => request('/api/rack-import/commit', { kind, csv: text }), async (data, status) => {
          assert.equal(status, 200);
          assert.deepEqual(data, { created: 5000, skipped: 0 });
          await verifyCsv(kind);
        });
      } finally { await cleanupCsv(kind); }
    }
  }
}

async function measureLayers() {
  for (let i = 0; i < 3; i++) {
    await sample('logicalGraph', () => request('/api/topology/graph?includePhysical=false'), (data, status) => {
      assert.equal(status, 200);
      assert.equal(data.nodes.length, 3000);
      assert.equal(data.edges.length, 30000);
      assert.equal(data.placements.length, 3000);
      assert.deepEqual(data.physicalLinks, []);
    });
    await sample('physicalLinks', () => request('/api/topology/physical-links'), (data, status) => {
      assert.equal(status, 200);
      assert.equal(data.data.length, 35000);
      assert.equal(data.data.filter(link => link.viaPanels.length > 0 && link.cableCount === 2).length, 5000);
    });
  }
}

async function measureBrowser() {
  const browser = await chromium.launch();
  let peakRssKb = 0;
  const measureRss = () => {
    const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss='], { encoding: 'utf8' }).trim().split('\n');
    const processes = rows.map(row => row.trim().split(/\s+/).map(Number));
    const descendants = new Set([process.pid]);
    while (processes.some(([pid, parent]) => descendants.has(parent) && !descendants.has(pid))) {
      for (const [pid, parent] of processes) if (descendants.has(parent)) descendants.add(pid);
    }
    const rss = processes.reduce((total, [pid, , kb]) => total + (pid !== process.pid && descendants.has(pid) ? kb : 0), 0);
    peakRssKb = Math.max(peakRssKb, rss);
  };
  const monitor = setInterval(measureRss, 250);
  try {
    const options = { locale: 'en-US', viewport: { width: 1440, height: 1000 }, storageState: {
      cookies: [], origins: [{ origin: web, localStorage: [{ name: 'netpulse_token', value: token }] }],
    } };
    const [rack] = await sql`SELECT id FROM racks WHERE name = 'Scale Rack 001'`;
    const pages = [
      ['rackList', '/racks', 'button:has-text("Scale Rack 001")'],
      ['rackDetail', `/racks/${rack.id}`, 'text=Scale Device 0001'],
      ['cables', '/cables', 'text=Scale Direct 5001'],
      ['topology', '/topology', '.react-flow__node:visible :text-matches("^Scale Device [0-9]{4} ·")'],
    ];
    for (const [name, path, selector] of pages) {
      for (let i = 0; i < 3; i++) {
        const context = await browser.newContext(options);
        const page = await context.newPage();
        if (name === 'topology') await page.addInitScript(() => {
          window.longTasks = [];
          new PerformanceObserver(list => window.longTasks.push(...list.getEntries().map(entry => entry.duration)))
            .observe({ type: 'longtask', buffered: true });
        });
        const failures = [];
        page.on('response', response => { if (response.url().startsWith(api) && response.status() >= 400) failures.push(response.status()); });
        try {
          const visible = await sample(name, async () => {
            const start = performance.now();
            const graph = name === 'topology' ? page.waitForResponse(r => new URL(r.url()).pathname === '/api/topology/graph', { timeout: 25000 }) : null;
            await page.goto(web + path, { waitUntil: 'commit', timeout: 25000 });
            if (graph) {
              const response = await graph;
              if (!response.ok()) return { ms: performance.now() - start, status: response.status(), data: [response.status()] };
            }
            await page.locator(selector).first().waitFor({ state: 'visible', timeout: 25000 });
            await page.evaluate(() => new Promise(requestAnimationFrame));
            const ms = performance.now() - start;
            const timing = name === 'topology' ? await page.evaluate(() => {
              const graph = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/api/topology/graph');
              return { graphDurationMs: graph?.duration, afterGraphMs: graph ? performance.now() - graph.responseEnd : null,
                longTasksMs: window.longTasks, connectionRows: document.querySelectorAll('tbody tr').length };
            }) : undefined;
            return { ms, status: 200, timing, data: failures };
          }, errors => assert.deepEqual(errors, []));
          if (name === 'topology' && i === 2 && visible) {
            await sample('topologyPhysical', async () => {
              const start = performance.now();
              await page.getByText('Physical cabling', { exact: true }).first().click();
              const edge = page.locator('.react-flow__edge[data-id^="physical:"]').first();
              await edge.waitFor({ state: 'visible', timeout: 25000 });
              return { ms: performance.now() - start, status: 200, data: failures };
            }, errors => assert.deepEqual(errors, []));
            await page.screenshot({ path: `${output}.topology.png`, timeout: 10000 });
            await sample('topologyPageTwo', async () => {
              const start = performance.now();
              const table = page.getByRole('table').last();
              const firstLink = table.locator('tbody tr').first().getByRole('link').first();
              const initial = await firstLink.getAttribute('href');
              await page.getByRole('button', { name: /next page/i }).click({ timeout: 5000 });
              const next = await firstLink.getAttribute('href');
              return { ms: performance.now() - start, status: 200, data: { initial, next, count: await table.locator('tbody tr').count() } };
            }, ({ initial, next, count }) => { assert.ok(initial && next && initial !== next); assert.equal(count, 50); });
          }
        } finally { await context.close(); }
      }
    }
    for (const [kind, text] of Object.entries(csv)) {
      for (let i = 0; i < 3; i++) {
        const context = await browser.newContext(options);
        const page = await context.newPage();
        try {
          await page.goto(web + '/racks/import');
          if (kind === 'cables') await page.getByText('Cables', { exact: true }).last().click();
          await page.locator('input[type=file]').setInputFiles({ name: `${kind}.csv`, mimeType: 'text/csv', buffer: Buffer.from(text) });
          const uploaded = async (endpoint, label, marker) => {
            const start = performance.now();
            const [result] = await Promise.all([
              page.waitForResponse(r => r.url() === `${api}/api/rack-import/${endpoint}`, { timeout: 45000 }),
              page.getByRole('button', { name: label, exact: true }).click(),
            ]);
            const data = await result.json();
            if (result.ok()) await page.getByText(marker, { exact: true }).first().waitFor({ state: 'visible' });
            return { ms: performance.now() - start, status: result.status(), data };
          };
          const preview = await sample(`${kind}FilePreview`, () => uploaded('preview', 'Preview', '5000'), (data, status) => {
            assert.equal(status, 200);
            assert.deepEqual(data.summary, { total: 5000, create: 5000, skip: 0, error: 0 });
          });
          if (preview) await sample(`${kind}FileCommit`, () => uploaded('commit', 'Import', 'Import completed'), async (data, status) => {
            assert.equal(status, 200);
            assert.deepEqual(data, { created: 5000, skipped: 0 });
            await verifyCsv(kind);
          });
        } finally {
          await context.close();
          await cleanupCsv(kind);
        }
      }
    }
  } finally {
    clearInterval(monitor);
    await browser.close();
    results.browserPeakRssKiB = peakRssKb;
    await save();
  }
}

async function explain() {
  const statements = {
    rackList: `SELECT r.id, (SELECT count(DISTINCT u) FROM rack_units ru CROSS JOIN LATERAL
      generate_series(ru.start_unit, ru.start_unit + ru.height_units - 1) u WHERE ru.rack_id = r.id),
      (SELECT count(*) FROM rack_units WHERE rack_id = r.id AND device_id IS NOT NULL)
      FROM racks r ORDER BY r.site, r.room, r.name`,
    cables: `SELECT c.* FROM cables c JOIN device_ports a ON a.id = c.port_a_id
      JOIN device_ports b ON b.id = c.port_b_id WHERE c.status = 'confirmed'
      ORDER BY c.status, c.created_at DESC LIMIT 50`,
    trace: `SELECT id, port_a_id, port_b_id FROM cables WHERE status = 'confirmed' AND
      (port_a_id = (SELECT port_a_id FROM cables WHERE label_id = 'Scale Panel Front 1') OR
       port_b_id = (SELECT port_a_id FROM cables WHERE label_id = 'Scale Panel Front 1'))`,
    topologyEndpoints: `SELECT id, name, device_id, rack_unit_id, paired_port_id FROM device_ports WHERE id IN
      (SELECT port_a_id FROM cables WHERE status = 'confirmed' UNION ALL SELECT port_b_id FROM cables WHERE status = 'confirmed')`,
    suggestionCandidates: `SELECT c.id, c.port_a_id, c.port_b_id, c.status, c.source FROM cables c
      WHERE EXISTS (SELECT 1 FROM device_ports p WHERE p.id = c.port_a_id AND p.device_id IS NOT NULL)
         OR EXISTS (SELECT 1 FROM device_ports p WHERE p.id = c.port_b_id AND p.device_id IS NOT NULL)`,
  };
  for (const [name, statement] of Object.entries(statements)) {
    const rows = await sql.unsafe(`EXPLAIN (ANALYZE, BUFFERS) ${statement}`);
    results[name] = rows.map(row => row['QUERY PLAN']);
  }
  const endpoints = await sql`SELECT port_a_id AS id FROM cables WHERE status = 'confirmed'
    UNION ALL SELECT port_b_id FROM cables WHERE status = 'confirmed'`;
  const candidates = await sql`SELECT id FROM device_ports WHERE device_id IS NOT NULL`;
  const portPlan = await sql`EXPLAIN (ANALYZE, BUFFERS) SELECT id, name, device_id, rack_unit_id, paired_port_id
    FROM device_ports WHERE id = any(${endpoints.map(row => row.id)}::uuid[])`;
  const candidatePlan = await sql`EXPLAIN (ANALYZE, BUFFERS) SELECT id, port_a_id, port_b_id, status, source FROM cables
    WHERE port_a_id = any(${candidates.map(row => row.id)}::uuid[]) OR port_b_id = any(${candidates.map(row => row.id)}::uuid[])`;
  for (const [name, plan] of [['topologyUuidArray', portPlan], ['suggestionsUuidArray', candidatePlan]]) {
    results[name] = plan.map(row => row['QUERY PLAN'].replace(/'\{[0-9a-f,-]+\}'::uuid\[\]/gi, "'<fixture UUIDs>'::uuid[]"));
  }
}

try {
  const [db] = await sql`SELECT current_database() AS name`;
  assert.equal(db.name, 'netpulse_cabling_scale');
  if (mode === 'seed') {
    const setup = await request('/api/setup/status');
    assert.equal(setup.data.needsSetup, true);
    const [counts] = await sql`SELECT (SELECT count(*)::int FROM racks) + (SELECT count(*)::int FROM devices) AS existing`;
    assert.equal(counts.existing, 0);
    const seed = await readFile(new URL('./cabling-scale-seed.sql', import.meta.url), 'utf8');
    await sql.begin(tx => tx.unsafe(seed).simple());
    const init = await request('/api/setup/init', { ...credentials, name: 'QA Administrator', siteName: 'Cabling Scale QA' });
    assert.equal(init.status, 201);
    await sql`ANALYZE`;
  }
  await validateInventory();
  if (mode === 'api' || mode === 'browser') {
    const login = await request('/api/auth/login', credentials);
    assert.equal(login.status, 200);
    token = login.data.token;
  }
  if (mode === 'api') {
    await measureApi();
    if (results.topology.some(row => row.ok)) await measureLayers();
  }
  if (mode === 'browser') await measureBrowser();
  if (mode === 'plans') await explain();
  await validateInventory();
  if (Object.values(results).some(rows => Array.isArray(rows) && rows.some(row => row.ok === false))) process.exitCode = 1;
} finally { await sql.end(); }
