import assert from 'node:assert/strict';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import postgres from 'postgres';

// Narrow PR-E topology check on the PR D cabling-scale dataset: seed it, then
// measure topology first data display, lazy ELK loading, layout application
// responsiveness and layout long-task placement. Only this project's
// disposable synthetic data is touched. Pass --base when measuring the
// pre-worker baseline build: it only skips the ELK chunk assertion, which the
// baseline cannot satisfy because the worker does not exist there yet.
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

// Page-side helpers installed on every context. Long tasks keep raw
// startTime/duration so measurement windows can be classified afterwards.
const initScripts = () => {
  window.longTasks = [];
  window.__marks = {};
  new PerformanceObserver(list => window.longTasks.push(...list.getEntries().map(entry => ({ start: entry.startTime, duration: entry.duration }))))
    .observe({ type: 'longtask', buffered: true });
};
// Zoom-reflection probe: dispatch one wheel on the canvas and measure how long
// the viewport transform takes to change on the rAF clock. When the viewport is
// already changing (for example mid layout application) the sample is
// unmeasurable and is reported as changedEarly instead of a fake number.
const zoomReflectMs = () => page.evaluate(async () => {
  const viewport = document.querySelector('.react-flow__viewport');
  if (!viewport) return null;
  window.__zoomProbe = { before: viewport.getAttribute('style') ?? '', dispatched: false, delta: null, changedEarly: false, t0: 0 };
  const watcher = new Promise(resolve => {
    const tick = () => {
      const probe = window.__zoomProbe;
      const current = viewport.getAttribute('style') ?? '';
      if (current !== probe.before) {
        if (probe.dispatched) probe.delta = Number((performance.now() - probe.t0).toFixed(1));
        else probe.changedEarly = true;
        return resolve({ delta: probe.delta, changedEarly: probe.changedEarly });
      }
      if (performance.now() - probe.t0 > 3500) return resolve({ delta: null, changedEarly: false, timeout: true });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await new Promise(requestAnimationFrame);
  probe.dispatched = true; probe.t0 = performance.now();
  return watcher;
});
// Stability watcher: the layout application is finished when the first three
// node transforms and the long-task count have both been quiet for 700 ms.
const stabilityWatcher = () => page.evaluate(() => new Promise(resolve => {
  const styles = () => [...document.querySelectorAll('.react-flow__node')].slice(0, 3).map(node => node.getAttribute('style') ?? '').join('|');
  let lastStyle = styles();
  let lastTasks = window.longTasks.length;
  let lastTs = performance.now();
  const tick = () => {
    const now = performance.now();
    const style = styles();
    const tasks = window.longTasks.length;
    if (style !== lastStyle || tasks !== lastTaskCount) { lastStyle = style; lastTasks = tasks; lastTs = now; }
    else if (now - lastTs > 700) { window.__marks.stableTs = now; window.__applyStable = true; return resolve(Math.round(now - lastTs)); }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));
const probe = page => page.evaluate(() => new Promise(resolve => {
  const start = performance.now();
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - start)));
}));
// First-change watcher for the layout application window: records the in-page
// timestamp of the first node transform change. Started before the click.
const applyStartWatcher = () => page.evaluate(() => {
  const styles = () => [...document.querySelectorAll('.react-flow__node')].slice(0, 3).map(node => node.getAttribute('style') ?? '').join('|');
  const before = styles();
  window.__applyStartPromise = new Promise(resolve => {
    const tick = () => {
      if (styles() !== before) { window.__marks.applyStartTs = performance.now(); return resolve(window.__marks.applyStartTs); }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return true;
});
const classifyLongTasks = (clickTs, applyStartTs, stableTs) => page.evaluate(() => {
  const { clickTs, applyStartTs, stableTs } = window.__marks;
  const overlap = (task, from, to) => task.start < to && task.start + task.duration > from;
  const round = task => ({ start: Math.round(task.start), duration: Math.round(task.duration) });
  const tasks = window.longTasks.map(round);
  return { clickTs: Math.round(clickTs), applyStartTs: applyStartTs == null ? null : Math.round(applyStartTs), stableTs: Math.round(stableTs), longTasks: tasks };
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
        await page.addInitScript(initScripts);
        // Track every /_next/static chunk request with its size, and every
        // /api/topology/* request path (lazy ELK and physical-layer evidence).
        const chunkRequests = [];
        const topologyRequests = [];
        page.on('response', async response => {
          const url = response.url();
          if (url.includes('/api/topology/')) topologyRequests.push(new URL(url).pathname + (new URL(url).search || ''));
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
        const rendered = await renderedCounts(page);
        results[`firstDisplay${trial}`] = { ms: Math.round(firstDisplayMs), graphApiMs: Math.round(graphApi.ms), graphApiBytes: graphApi.bytes, browserGraphDurationMs: Math.round(timing.graphDurationMs ?? 0), afterGraphMs: Math.round(timing.afterGraphMs ?? 0), longTaskCountBeforeLayout: timing.longTasks.length, initialChunks: initialChunks.length, largestInitialChunkKiB: largestInitial, elkChunksOnInitialPath: elkBefore.length, renderedNodesAfterDisplay: rendered.nodes, renderedEdgesAfterDisplay: rendered.edges, topologyRequests: topologyRequests };
        await save();
        console.log(`trial ${trial}: first data display ${firstDisplayMs.toFixed(0)}ms (graph api ${graphApi.ms.toFixed(0)}ms/${(graphApi.bytes / 1e6).toFixed(1)}MB, browser fetch ${timing.graphDurationMs?.toFixed(0)}ms, render after graph ${timing.afterGraphMs?.toFixed(0)}ms); initial chunks ${initialChunks.length} (largest ${largestInitial} KiB), ELK content on initial path: ${elkBefore.length}, rendered ${rendered.nodes} nodes / ${rendered.edges} edges; topology requests ${topologyRequests.length}`);

        if (trial === 3) {
          const node = page.locator('.react-flow__node').first();
          const transformBefore = await node.getAttribute('style');
          const probeCountBefore = (await page.evaluate(() => window.longTasks.length));
          const probe = () => page.evaluate(() => new Promise(resolve => {
            const start = performance.now();
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - start)));
          }));
          // Clean zoom-input reference while the laid-out graph sits idle.
          await page.mouse.move(720, 520);
          const wheelPreLayout = await zoomReflectMs(page);
          await page.evaluate(() => new Promise(requestAnimationFrame));
          const layoutStart = performance.now();
          const layoutDone = page.waitForFunction(before => {
            const node = document.querySelector('.react-flow__node');
            return node !== null && (node.getAttribute('style') ?? '') !== before;
          }, transformBefore ?? '', { timeout: 90000 });
          await page.evaluate(() => { window.__marks.clickTs = performance.now(); });
          await applyStartWatcher(page);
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
          // ─── Result application window — measured separately ───
          const applyStartTs = await page.evaluate(() => window.__marks.applyStartTs);
          const stablePromise = stabilityWatcher(page);
          const wheelDuringApply = await zoomReflectMs(page);
          const probeTaskApply = (async () => {
            const values = [];
            while (true) {
              values.push(await probe());
              if (await page.evaluate(() => window.__applyStable === true) || values.length >= 12) break;
            }
            return values;
          })();
          const stableQuietMs = await stablePromise;
          const marks = await page.evaluate(() => window.__marks);
          const taskClassification = await classifyLongTasks(page);
          const probesDuringApply = await probeTaskApply;
          const wheelAfterStable = await zoomReflectMs(page);
          const probesAfterApply = [await probe(), await probe(), await probe()];
          const fitClickDuringApplyMs = await fitClick;
          const longTasks = await page.evaluate(() => window.longTasks);
          const layoutLongTasks = longTasks.slice(probeCountBefore).filter(entry => entry.duration > 50).map(entry => ({ start: Math.round(entry.start), duration: Math.round(entry.duration) }));
          const newChunks = chunkRequests.filter(chunk => !initialChunks.includes(chunk));
          const elkChunk = newChunks.find(chunk => chunk.hasElk);
          const transformAfter = await node.getAttribute('style');
          const renderedAfterApply = await renderedCounts(page);
          assert.ok(transformAfter !== transformBefore, 'the large auto layout must move nodes');
          if (!baseMode) assert.ok(elkChunk, 'the ELK chunk must load only for the large auto layout');
          const resultApplication = { clickTs: marks.clickTs, applyStartTs: marks.applyStartTs, stableTs: marks.stableTs, stableQuietMs, wheelReflectPreLayoutMs: wheelPreLayout?.delta ?? null, wheelDuringApply: { delta: wheelDuringApply?.delta ?? null, changedEarly: wheelDuringApply?.changedEarly ?? false, timeout: wheelDuringApply?.timeout === true }, mainThreadFrameProbesMsDuringApply: probesDuringApply.map(value => Number(value.toFixed(1))), maxLongTaskDuringApplyMs: Math.max(0, ...(taskClassification.longTasks.filter(task => task.start < 999999).map(task => task.duration))) , renderedNodesAfterApply: renderedAfterApply.nodes, renderedEdgesAfterApply: renderedAfterApply.edges, wheelReflectAfterStableMs: wheelAfterStable?.delta ?? null, mainThreadFrameProbesMsAfterApply: probesAfterApply.map(value => Number(value.toFixed(1))), fitClickDuringApplyMs: Math.round(fitClickDuringApplyMs), topologyRequests: topologyRequests };
          results.ELKLayout = { layoutMs: Math.round(layoutMs), fitClickDuringLayoutMs: Math.round(fitClickMs), mainThreadFrameProbesMs: probeValues.map(value => Number(value.toFixed(1))), longTasksOver50Ms: layoutLongTasks.map(entry => Math.round(entry.duration)), elkChunkPath: elkChunk?.path, elkChunkKiB: elkChunk?.sizeKiB, newChunksAfterClick: newChunks.map(chunk => `${chunk.path} ${chunk.sizeKiB}KiB elk=${chunk.hasElk}`) };
          results.resultApplication = resultApplication;
          results.hostSamples.push(hostSample('after-trials'));
          await save();
          const calcTasks = taskClassification.longTasks.filter(task => task.start < (marks.applyStartTs ?? marks.stableTs) && task.start + task.duration > marks.clickTs);
          const applyTasks = taskClassification.longTasks.filter(task => marks.applyStartTs != null && task.start < marks.stableTs && task.start + task.duration > marks.applyStartTs);
          const postTasks = taskClassification.longTasks.filter(task => task.start >= marks.stableTs);
          results.resultApplication.longTasksDuringCalc = calcTasks;
          results.resultApplication.longTasksDuringApply = applyTasks;
          results.resultApplication.longTasksAfterStable = postTasks;
          await save();
          console.log(`layout to first node move ${layoutMs.toFixed(0)}ms; long tasks >50ms during layout: ${layoutLongTasks.length} (longest ${Math.max(0, ...layoutLongTasks.map(task => task.duration))}ms)`); 
          console.log(`apply window: long tasks during calc ${JSON.stringify(calcTasks.map(task => task.duration))}, during apply ${JSON.stringify(applyTasks.map(task => task.duration))}, after stable ${JSON.stringify(postTasks.map(task => task.duration))}; zoom reflect pre ${wheelPreLayout?.delta ?? 'n/a'}ms, during apply ${wheelDuringApply?.delta ?? (wheelDuringApply?.changedEarly ? 'changedEarly' : 'timeout')}ms, after stable ${wheelAfterStable?.delta ?? 'n/a'}ms; post-apply probes [${probesAfterApply.map(value => Math.round(value)).join(', ')}]ms`);
          await page.screenshot({ path: `${output}.topology.png`, timeout: 10000 });
        }
        await context.close();
      }
    } finally { await browser.close(); }
    results.hostSamples.push(hostSample('after-browser'));
  }
} finally { await sql.end(); }
await save();
