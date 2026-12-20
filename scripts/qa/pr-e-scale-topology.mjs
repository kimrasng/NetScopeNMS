import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import postgres from 'postgres';

// Narrow PR-E topology check on the PR D cabling-scale dataset: seed it, then
// measure topology first data display, lazy ELK loading and layout input
// responsiveness. Only this project's disposable synthetic data is touched.
const project = 'netpulse-pr-e-scale';
const api = 'http://127.0.0.1:24500';
const web = 'http://127.0.0.1:23200';
const compose = ['compose', '-p', project, '-f', 'docker-compose.pr-e-scale.yml'];
for (const [service, port] of [['postgres', '5432'], ['redis', '6379'], ['api', '4000']]) {
  const id = execFileSync('docker', [...compose, 'ps', '-q', service], { encoding: 'utf8' }).trim();
  assert.ok(id, `Missing disposable Compose service ${service}`);
  const [container] = JSON.parse(execFileSync('docker', ['inspect', id], { encoding: 'utf8' }));
  assert.equal(container.Config.Labels['com.docker.compose.project'], project);
  assert.equal(container.Config.Labels['com.docker.compose.project.working_dir'], process.cwd());
  assert.deepEqual(container.NetworkSettings.Ports[`${port}/tcp`], [{ HostIp: '127.0.0.1', HostPort: { postgres: '25632', redis: '26679', api: '24500' }[service] }]);
}

const [mode, output = 'pr-e-scale-topology.json'] = process.argv.slice(2);
assert.ok(['seed', 'topology'].includes(mode), 'usage: pr-e-scale-topology.mjs seed|topology [evidence.json]');

const sql = postgres('postgresql://netpulse:pr-e-scale-disposable@127.0.0.1:25632/netpulse_pr_e_scale', { max: 1 });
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
    signal: AbortSignal.timeout(60000),
  });
  const text = await response.text();
  const data = JSON.parse(text);
  return { status: response.status, ms: performance.now() - start, bytes: Buffer.byteLength(text), data };
}

async function validateInventory() {
  const [inventory] = await sql`SELECT
    (SELECT count(*)::int FROM racks) AS racks,
    (SELECT count(*)::int FROM devices) AS devices,
    (SELECT count(*)::int FROM device_ports) AS ports,
    (SELECT count(*)::int FROM cables WHERE status = 'confirmed') AS confirmed`;
  assert.deepEqual({ ...inventory }, { racks: 200, devices: 3000, ports: 100000, confirmed: 40000 });
  results.inventory = inventory;
}

try {
  const [db] = await sql`SELECT current_database() AS name`;
  assert.equal(db.name, 'netpulse_pr_e_scale');
  if (mode === 'seed') {
    const setup = await request('/api/setup/status');
    assert.equal(setup.data.needsSetup, true);
    const [counts] = await sql`SELECT (SELECT count(*)::int FROM racks) + (SELECT count(*)::int FROM devices) AS existing`;
    assert.equal(counts.existing, 0);
    const seed = await readFile(new URL('./cabling-scale-seed.sql', import.meta.url), 'utf8');
    await sql.begin(tx => tx.unsafe(seed).simple());
    const init = await request('/api/setup/init', { ...credentials, name: 'QA Administrator', siteName: 'Cabling Scale PR-E' });
    assert.equal(init.status, 201);
    await sql`ANALYZE`;
    results.seeded = true;
    await save();
    console.log('scale dataset seeded');
  }
  if (mode === 'topology') {
    const login = await request('/api/auth/login', credentials);
    assert.equal(login.status, 200);
    token = login.data.token;
    await validateInventory();
    const browser = await chromium.launch();
    try {
      const options = { locale: 'en-US', viewport: { width: 1440, height: 1000 }, storageState: {
        cookies: [], origins: [{ origin: web, localStorage: [{ name: 'netpulse_token', value: token }] }],
      } };
      for (let trial = 1; trial <= 3; trial++) {
        const context = await browser.newContext(options);
        const page = await context.newPage();
        await page.addInitScript(() => {
          window.longTasks = [];
          new PerformanceObserver(list => window.longTasks.push(...list.getEntries().map(entry => entry.duration)))
            .observe({ type: 'longtask', buffered: true });
        });
        // Track every /_next/static chunk request with its size.
        const chunkRequests = [];
        page.on('response', async response => {
          const url = response.url();
          if (!url.includes('/_next/static/')) return;
          let size = 0;
          let hasElk = false;
          try {
            const body = await response.body();
            size = body.length;
            hasElk = body.includes('Sugiyama') || body.includes('elkjs') || body.toLowerCase().includes('elk');
          } catch {}
          chunkRequests.push({ path: new URL(url).pathname.split('chunks/')[1] ?? url.split('/_next/static/')[1], sizeKiB: Math.round(size / 1024), hasElk });
        });
        const start = performance.now();
        const graph = page.waitForResponse(r => new URL(r.url()).pathname === '/api/topology/graph', { timeout: 30000 });
        await page.goto(web + '/topology', { waitUntil: 'commit', timeout: 30000 });
        const graphResponse = await graph;
        assert.ok(graphResponse.ok());
        const graphApi = await request('/api/topology/graph?includePhysical=false');
        assert.equal(graphApi.data.nodes.length, 3000);
        assert.equal(graphApi.data.edges.length, 30000);
        assert.equal(graphApi.data.placements.length, 3000);
        await page.locator('.react-flow__node:visible').first().waitFor({ state: 'visible', timeout: 30000 });
        await page.evaluate(() => new Promise(requestAnimationFrame));
        const firstDisplayMs = performance.now() - start;
        const timing = await page.evaluate(() => {
          const graph = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/api/topology/graph');
          return { graphDurationMs: graph?.duration ?? null, afterGraphMs: graph ? performance.now() - graph.responseEnd : null, longTasks: window.longTasks };
        });
        // Allow tracked response bodies of on-screen chunks to settle.
        await page.waitForTimeout(300);
        const initialChunks = [...chunkRequests];
        const elkBefore = initialChunks.filter(chunk => chunk.hasElk);
        const largestInitial = Math.max(...initialChunks.map(chunk => chunk.sizeKiB), 0);
        results[`firstDisplay${trial}`] = { ms: Math.round(firstDisplayMs), graphApiMs: Math.round(graphApi.ms), graphApiBytes: graphApi.bytes, browserGraphDurationMs: Math.round(timing.graphDurationMs ?? 0), afterGraphMs: Math.round(timing.afterGraphMs ?? 0), longTaskCountBeforeLayout: timing.longTasks.length, initialChunks: initialChunks.length, largestInitialChunkKiB: largestInitial, elkChunksOnInitialPath: elkBefore.length };
        await save();
        console.log(`trial ${trial}: first data display ${firstDisplayMs.toFixed(0)}ms (graph api ${graphApi.ms.toFixed(0)}ms/${(graphApi.bytes / 1e6).toFixed(1)}MB, browser fetch ${timing.graphDurationMs?.toFixed(0)}ms, render after graph ${timing.afterGraphMs?.toFixed(0)}ms); initial chunks ${initialChunks.length} (largest ${largestInitial} KiB), ELK content on initial path: ${elkBefore.length}`);

        if (trial === 3) {
          const node = page.locator('.react-flow__node').first();
          const transformBefore = await node.getAttribute('style');
          const probeCountBefore = (await page.evaluate(() => window.longTasks.length));
          const probe = () => page.evaluate(() => new Promise(resolve => {
            const start = performance.now();
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - start)));
          }));
          const layoutStart = performance.now();
          const layoutDone = page.waitForFunction(before => {
            const node = document.querySelector('.react-flow__node');
            return node !== null && (node.getAttribute('style') ?? '') !== before;
          }, transformBefore ?? '', { timeout: 90000 });
          await page.getByRole('button', { name: 'Auto layout' }).click();
          // Start main-thread responsiveness probes immediately after the click.
          const probeTask2 = (async () => {
            const values = [];
            for (let i = 0; i < 10; i++) values.push(await probe());
            return values;
          })();
          const fitClick = (async () => {
            const clickStart = performance.now();
            await page.getByRole('button', { name: 'Fit all devices' }).first().click();
            return performance.now() - clickStart;
          })();
          await layoutDone;
          const layoutMs = performance.now() - layoutStart;
          const probeValues = await probeTask2;
          const fitClickMs = await fitClick;
          const longTasks = await page.evaluate(() => window.longTasks);
          const layoutLongTasks = longTasks.slice(probeCountBefore).filter(entry => entry > 50);
          const newChunks = chunkRequests.filter(chunk => !initialChunks.includes(chunk));
          const elkChunk = newChunks.find(chunk => chunk.hasElk);
          const transformAfter = await node.getAttribute('style');
          assert.ok(transformAfter !== transformBefore, 'ELK layout must move nodes');
          assert.ok(elkChunk, 'the ELK chunk must load only for the large auto layout');
          results.ELKLayout = { layoutMs: Math.round(layoutMs), fitClickDuringLayoutMs: Math.round(fitClickMs), mainThreadFrameProbesMs: probeValues.map(value => Number(value.toFixed(1))), longTasksOver50Ms: layoutLongTasks.map(entry => Math.round(entry)), elkChunkPath: elkChunk.path, elkChunkKiB: elkChunk.sizeKiB, newChunksAfterClick: newChunks.map(chunk => `${chunk.path} ${chunk.sizeKiB}KiB elk=${chunk.hasElk}`) };
          await save();
          console.log(`ELK layout: ${layoutMs.toFixed(0)}ms; ELK chunk ${elkChunk.path} ${elkChunk.sizeKiB}KiB loaded only after the click; fit-click during layout completed in ${fitClickMs.toFixed(0)}ms; main-thread 2-frame samples [${probeValues.map(value => Math.round(value)).join(', ')}]ms; long tasks >50ms during layout: ${layoutLongTasks.length}`);
          await page.screenshot({ path: `${output}.topology.png`, timeout: 10000 });
        }
        await context.close();
      }
    } finally { await browser.close(); }
  }
} finally { await sql.end(); }
