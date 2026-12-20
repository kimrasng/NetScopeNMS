import assert from 'node:assert/strict';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import postgres from 'postgres';

// Narrow PR-E topology check on the PR D cabling-scale dataset: seed it, then
// measure topology first data display, lazy ELK loading and layout input
// responsiveness. Only this project's disposable synthetic data is touched.
// Pass --base when measuring the pre-worker baseline build: it only skips the
// ELK chunk assertion, which the baseline cannot satisfy because the worker
// does not exist there. The three first-display trials and the click→first
// node move layout measurement keep their original definitions. The layout
// application window is watched through stable node identities (data-id), so
// viewport-only changes (wheel zoom or a fit re-render) cannot fake it.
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

const baseMode = process.argv.includes('--base');
const [mode, output = 'pr-e-scale-topology.json'] = process.argv.slice(2).filter(argument => argument !== '--base');
assert.ok(['seed', 'topology'].includes(mode), 'usage: pr-e-scale-topology.mjs seed|topology [--base] [evidence.json]');

const sql = postgres('postgresql://netpulse:pr-e-scale-disposable@127.0.0.1:25632/netpulse_pr_e_scale', { max: 1 });
const credentials = { email: 'qa-admin@example.test', password: 'QA-local-2026!' };
let token;
const results = {
  mode: baseMode ? 'topology-base' : mode,
  head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  environment: { node: process.version, platform: os.platform(), arch: os.arch(), cpus: os.cpus().length, totalMemGiB: Math.round(os.totalmem() / 2 ** 30) },
};
const save = () => writeFile(resolve(output), JSON.stringify(results, null, 2) + '\n');
const containerSample = () => {
  const lines = execFileSync('docker', ['stats', '--no-stream', '--format', '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}'], { encoding: 'utf8' }).trim().split('\n');
  return lines.map(line => { const [name, cpuPerc, memUsage] = line.split('\t'); return { name, cpuPerc, memUsage }; });
};
const hostSample = tag => ({ tag, at: new Date().toISOString(), loadavg: os.loadavg().map(value => Number(value.toFixed(2))), containers: containerSample() });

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

// ─── In-page instrumentation helpers (installed per context) ───────────────────
// Long tasks keep raw startTime/duration so post-run window classification is
// possible without redefining the original per-trial counts.
const pageInit = () => {
  window.longTasks = [];
  window.__marks = {};
  window.__zoomProbe = null;
  window.__applyStable = false;
  window.__elkProbe = [];
  new PerformanceObserver(list => window.longTasks.push(...list.getEntries().map(entry => ({ start: entry.startTime, duration: entry.duration }))))
    .observe({ type: 'longtask', buffered: true });
  // Passive worker probe: records what the layout worker is asked and when it
  // answers, without touching application code.
  const NativeWorker = window.Worker;
  window.Worker = function (url, options) {
    const worker = new NativeWorker(url, options);
    const probe = { url: String(url), postedAt: null, pairs: null, children: null, respondedAt: null, positions: null, workerError: null, workerErrorMessage: null };
    window.__elkProbe.push(probe);
    const originalPostMessage = worker.postMessage.bind(worker);
    worker.postMessage = message => { probe.postedAt = performance.now(); probe.pairs = message?.graph?.edges?.length ?? null; probe.children = message?.graph?.children?.length ?? null; return originalPostMessage(message); };
    worker.addEventListener('message', event => { probe.respondedAt = performance.now(); probe.positions = event.data?.layout?.children?.length ?? null; probe.workerError = event.data?.error ?? null; });
    worker.addEventListener('error', event => { probe.workerError = event.error?.name ?? 'error'; probe.workerErrorMessage = String(event.message ?? 'error event').slice(0, 200); });
    return worker;
  };
};
// Arms a zoom-reflection probe: returns a watcher promise on window that
// resolves {delta, changedEarly, timeout} for one wheel on the canvas. The
// wheel target is the current center of the React Flow pane.
const zoomReflect = page => page.evaluate(() => {
  const pane = document.querySelector('.react-flow__pane');
  if (!pane || !viewportTransforms()) return null;
  function viewportTransforms() {
    const viewport = document.querySelector('.react-flow__viewport');
    return viewport ? viewport.getAttribute('style') ?? '' : null;
  }
  window.__zoomProbe = { before: viewportTransforms(), dispatched: false, delta: null, changedEarly: false, t0: performance.now(), rect: pane.getBoundingClientRect() };
  window.__zoomWatch = new Promise(resolve => {
    const tick = () => {
      const probe = window.__zoomProbe;
      const current = viewportTransforms();
      if (current !== probe.before) {
        if (probe.dispatched) probe.delta = Number((performance.now() - probe.t0).toFixed(1));
        else probe.changedEarly = true;
        return resolve({ delta: probe.delta, changedEarly: probe.changedEarly, timeout: false });
      }
      if (performance.now() - probe.t0 > 3500) return resolve({ delta: null, changedEarly: probe.changedEarly, timeout: true });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return { x: window.__zoomProbe.rect.x + window.__zoomProbe.rect.width / 2, y: window.__zoomProbe.rect.y + window.__zoomProbe.rect.height / 2 };
}).then(async target => {
  if (!target) return null;
  await page.evaluate(() => { if (window.__zoomProbe) { window.__zoomProbe.dispatched = true; } });
  await page.mouse.move(target.x, target.y);
  await page.mouse.wheel(0, -240);
  return await page.evaluate(() => window.__zoomWatch);
});
// Layout-change watcher over a persistent id→translate map: nodes that leave
// the viewport and come back with their old position are ignored, so viewport
// pans, zooms and fit re-renders cannot fake a layout application, while any
// real position change for a known node resolves the watcher.
const armLayoutWatch = page => page.evaluate(() => {
  const translate = element => (element.getAttribute('style') || '').match(/transform:\s*translate\([^)]+\)/)?.[0] ?? '';
  window.__positions = window.__positions ?? new Map();
  window.__layoutWatch = new Promise(resolve => {
    const tick = () => {
      let changed = false;
      for (const element of document.querySelectorAll('.react-flow__node')) {
        const id = element.getAttribute('data-id');
        const value = translate(element);
        if (window.__positions.has(id) && window.__positions.get(id) !== value) changed = true;
        if (window.__positions.get(id) !== value) window.__positions.set(id, value);
      }
      if (changed) return resolve(performance.now());
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return window.__positions.size;
});
// Quiet watcher on the same persistent map plus long-task activity: the window
// closes after 700 ms with no long task ending and no real position change.
const watchQuiet = page => page.evaluate(() => {
  const translate = element => (element.getAttribute('style') || '').match(/transform:\s*translate\([^)]+\)/)?.[0] ?? '';
  let lastTasks = window.longTasks.length;
  let lastTs = performance.now();
  const started = performance.now();
  window.__quietWatch = new Promise(resolve => {
    const tick = () => {
      const now = performance.now();
      let changed = false;
      for (const element of document.querySelectorAll('.react-flow__node')) {
        const id = element.getAttribute('data-id');
        const value = translate(element);
        if (window.__positions.has(id) && window.__positions.get(id) !== value) changed = true;
        window.__positions.set(id, value);
      }
      const tasks = window.longTasks.length;
      if (changed || tasks !== lastTasks) { lastTasks = tasks; lastTs = now; }
      else if (now - lastTs > 700) { window.__marks.quietTs = now; window.__applyStable = true; return resolve(Math.round(now - lastTs)); }
      else if (now - started > 90_000) { window.__marks.quietTs = now; window.__applyStable = true; return resolve(-1); }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return true;
});
const readMarks = page => page.evaluate(() => ({ clickTs: window.__marks.clickTs ?? null, applyStartTs: window.__marks.applyStartTs ?? null, quietTs: window.__marks.quietTs ?? null }));
// Classifies long tasks around the measured windows (overlap semantics: a task
// that spans a boundary appears in both classes).
const classifyLongTasks = page => page.evaluate(() => {
  const { clickTs, applyStartTs, quietTs } = window.__marks;
  if (clickTs == null || quietTs == null) return null;
  const overlap = (task, from, to) => task.start < to && task.start + task.duration > from;
  const round = task => ({ start: Math.round(task.start), duration: Math.round(task.duration) });
  const tasks = window.longTasks.map(round);
  return {
    clickTs: Math.round(clickTs),
    applyStartTs: applyStartTs == null ? null : Math.round(applyStartTs),
    quietTs: Math.round(quietTs),
    longTasksDuringCalc: tasks.filter(task => overlap(task, clickTs, applyStartTs ?? quietTs)),
    longTasksDuringApply: tasks.filter(task => applyStartTs != null && overlap(task, applyStartTs, quietTs)),
    longTasksAfterQuiet: tasks.filter(task => task.start >= quietTs),
  };
});
const renderedCounts = page => page.evaluate(() => ({ nodes: document.querySelectorAll('.react-flow__node').length, edges: document.querySelectorAll('.react-flow__edge').length }));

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
    results.hostSamples = [hostSample('before-trials')];
    const browser = await chromium.launch();
    try {
      const options = { locale: 'en-US', viewport: { width: 1440, height: 1000 }, storageState: {
        cookies: [], origins: [{ origin: web, localStorage: [{ name: 'netpulse_token', value: token }] }],
      } };
      for (let trial = 1; trial <= 3; trial++) {
        const context = await browser.newContext(options);
        const page = await context.newPage();
        await page.addInitScript(pageInit);
        page.on('pageerror', error => { (results.pageErrors ??= []).push(`${trial}: ${String(error).slice(0, 300)}`); });
        page.on('worker', worker => { (results.workers ??= []).push(`${trial}: ${worker.url().split('/').pop()}`); });
        page.on('console', message => { if (message.type() === 'error') (results.consoleErrors ??= []).push(`${trial}: ${message.text().slice(0, 300)}`); });
        // Track every /_next/static chunk request with its size, and every
        // /api/topology/* request path (lazy ELK and physical-layer evidence).
        const chunkRequests = [];
        const topologyRequests = [];
        page.on('response', async response => {
          const url = response.url();
          if (url.includes('/api/topology/')) { const parsed = new URL(url); topologyRequests.push(parsed.pathname + (parsed.search || '')); }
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
          return { graphDurationMs: graph?.duration ?? null, afterGraphMs: graph ? performance.now() - graph.responseEnd : null, longTaskCount: window.longTasks.length };
        });
        // Allow tracked response bodies of on-screen chunks to settle.
        await page.waitForTimeout(300);
        const initialChunks = [...chunkRequests];
        const elkBefore = initialChunks.filter(chunk => chunk.hasElk);
        const largestInitial = Math.max(...initialChunks.map(chunk => chunk.sizeKiB), 0);
        const rendered = await renderedCounts(page);
        results[`firstDisplay${trial}`] = { ms: Math.round(firstDisplayMs), graphApiMs: Math.round(graphApi.ms), graphApiBytes: graphApi.bytes, browserGraphDurationMs: Math.round(timing.graphDurationMs ?? 0), afterGraphMs: Math.round(timing.afterGraphMs ?? 0), longTaskCountBeforeLayout: timing.longTaskCount, initialChunks: initialChunks.length, largestInitialChunkKiB: largestInitial, elkChunksOnInitialPath: elkBefore.length, renderedNodesAfterDisplay: rendered.nodes, renderedEdgesAfterDisplay: rendered.edges, topologyRequests: topologyRequests };
        await save();
        console.log(`trial ${trial}: first data display ${firstDisplayMs.toFixed(0)}ms (graph api ${graphApi.ms.toFixed(0)}ms/${(graphApi.bytes / 1e6).toFixed(1)}MB, browser fetch ${timing.graphDurationMs?.toFixed(0)}ms, render after graph ${timing.afterGraphMs?.toFixed(0)}ms); initial chunks ${initialChunks.length} (largest ${largestInitial} KiB), ELK content on initial path: ${elkBefore.length}, rendered ${rendered.nodes} nodes / ${rendered.edges} edges; topology requests ${JSON.stringify(topologyRequests)}`);

        if (trial === 3) {
          const node = page.locator('.react-flow__node').first();
          const transformBefore = await node.getAttribute('style');
          const probe = () => page.evaluate(() => new Promise(resolve => {
            const start = performance.now();
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - start)));
          }));
          // Clean zoom-input reference while the laid-out graph sits idle.
          const wheelPreLayout = await zoomReflect(page);
          await page.evaluate(() => new Promise(requestAnimationFrame));
          const layoutStart = performance.now();
          const layoutDone = page.waitForFunction(() => window.__layoutApplied === true, undefined, { timeout: 300_000 });
          await page.evaluate(() => { window.__layoutApplied = false; });
          await armLayoutWatch(page);
          await page.evaluate(() => { window.__marks.clickTs = performance.now(); window.__layoutWatch.then(timestamp => { window.__marks.applyStartTs = timestamp; window.__layoutApplied = true; }); });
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
          // ─── Result application window — separately instrumented ───
          await watchQuiet(page);
          const wheelDuringApply = await zoomReflect(page);
          const probeTaskApply = (async () => {
            const values = [];
            while (true) {
              values.push(await probe());
              if ((await page.evaluate(() => window.__applyStable === true)) || values.length >= 12) break;
            }
            return values;
          })();
          const quietMs = await page.evaluate(() => window.__quietWatch);
          const marks = await readMarks(page);
          const classification = await classifyLongTasks(page);
          const probesDuringApply = await probeTaskApply;
          const wheelAfterQuiet = await zoomReflect(page);
          const probesAfterApply = [await probe(), await probe(), await probe()];
          const fitClickPostMs = (async () => {
            const clickStart = performance.now();
            await page.getByRole('button', { name: 'Fit all devices' }).first().click();
            return performance.now() - clickStart;
          })();
          const fitClickPostStableMs = await fitClickPostMs;
          const longTasks = await page.evaluate(() => window.longTasks);
          const newChunks = chunkRequests.filter(chunk => !initialChunks.includes(chunk));
          const elkChunk = newChunks.find(chunk => chunk.hasElk);
          const transformAfter = await node.getAttribute('style');
          const renderedAfterApply = await renderedCounts(page);
          const elkProbe = await page.evaluate(() => window.__elkProbe);
          assert.ok(transformAfter !== transformBefore, 'the large auto layout must move nodes');
          if (!baseMode) assert.ok(elkChunk, 'the ELK chunk must load only for the large auto layout');
          const calcTasks = classification?.longTasksDuringCalc ?? longTasks.slice().filter(entry => entry.duration > 50);
          const applyTasks = classification?.longTasksDuringApply ?? [];
          const postTasks = classification?.longTasksAfterQuiet ?? [];
          results.ELKLayout = { layoutMs: Math.round(layoutMs), fitClickDuringLayoutMs: Math.round(fitClickMs), mainThreadFrameProbesMs: probeValues.map(value => Number(value.toFixed(1))), longTasksOver50Ms: calcTasks.filter(entry => entry.duration > 50), elkChunkPath: elkChunk?.path ?? null, elkChunkKiB: elkChunk?.sizeKiB ?? null, newChunksAfterClick: newChunks.map(chunk => `${chunk.path} ${chunk.sizeKiB}KiB elk=${chunk.hasElk}`) };
          results.resultApplication = { ...classification, quietMs, wheelReflectPreLayout: wheelPreLayout, wheelDuringApply, probesDuringApplyMs: probesDuringApply.map(value => Number(value.toFixed(1))), wheelReflectAfterQuiet: wheelAfterQuiet, probesAfterApplyMs: probesAfterApply.map(value => Number(value.toFixed(1))), fitClickPostStableMs: Math.round(fitClickPostStableMs), renderedNodesAfterApply: renderedAfterApply.nodes, renderedEdgesAfterApply: renderedAfterApply.edges, topologyRequests, elkChunkLoadedForLargeLayout: Boolean(elkChunk), elkProbe };
          await save();
          console.log(`layout to first node move: ${layoutMs.toFixed(0)}ms; fit click during calc: ${fitClickMs.toFixed(0)}ms; calc-frame probes [${probeValues.map(value => Math.round(value)).join(', ')}]ms`);
          console.log(`apply window: long tasks during calc(${(calcTasks.map(entry => Math.round(entry.duration))).join(', ') || 'none'}) during apply(${(applyTasks.map(entry => Math.round(entry.duration))).join(', ') || 'none'}) after quiet(${(postTasks.map(entry => Math.round(entry.duration))).join(', ') || 'none'}); wheel reflect pre ${wheelPreLayout?.delta ?? (wheelPreLayout?.changedEarly ? 'changedEarly' : 'timeout')}ms, during apply ${wheelDuringApply?.delta ?? (wheelDuringApply?.changedEarly ? 'changedEarly' : 'timeout')}ms, after quiet ${wheelAfterQuiet?.delta ?? (wheelAfterQuiet?.changedEarly ? 'changedEarly' : 'timeout')}ms; apply probes [${probesDuringApply.map(value => Math.round(value)).join(', ')}]ms; quiet ${quietMs}ms`);
          await page.screenshot({ path: `${output}.topology.png`, timeout: 10000 });
        }
        await context.close();
      }
    } finally { await browser.close(); }
    results.hostSamples.push(hostSample('after-browser'));
    await save();
  }
} finally { await sql.end(); }
await save();
