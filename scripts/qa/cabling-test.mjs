import { writeFile } from 'node:fs/promises';
import Redis from 'ioredis';
import { Queue } from 'bullmq';
import { snmpWalk } from '../../packages/polling-engine/src/index.ts';

const out = process.env.TEST_OUTPUT_DIR ?? '/qa';
const base = process.env.TEST_API_URL ?? 'http://127.0.0.1:4000';
if (!['localhost', '127.0.0.1'].includes(new URL(base).hostname) || !process.env.TEST_DATABASE_URL?.includes('/netpulse_qa')) throw new Error('QA lab services required');

// Physical truth of the lab (see docker-compose.qa.yml, profile "cabling"):
//   L1 A:GigabitEthernet0/1 <-> B:Ethernet1   reported by A (local table, lldp) and by B (inferred) => one suggestion
//   L2 B:Ethernet2          <-> C:Ethernet1   reported by B only (same index, lldp_inferred)
//   L3 A:GigabitEthernet0/3 <-> C:Ethernet2   reported by A only (local table, lldp)
//   L4 C:Ethernet3          <-> B:Ethernet3   reported by C with a shifted port number => Ethernet4 (wrong) or flagged
//   L5 C:Ethernet?          <-> A:GigabitEthernet0/2   reported by C with a port number that matches no interface
const lab = {
  A: { name: 'QA-Cabling-A', ip: '172.28.240.21', mode: 'local-table', interfaces: 3 },
  B: { name: 'QA-Cabling-B', ip: '172.28.240.22', mode: 'no-local-same-index', interfaces: 3 },
  C: { name: 'QA-Cabling-C', ip: '172.28.240.23', mode: 'no-local-different-index', interfaces: 4 },
};
const tag = 'qa-cabling';
const results = [];
const check = (name, passed, detail = {}) => { results.push({ name, passed: Boolean(passed), detail }); console.log(`${passed ? 'PASS' : 'FAIL'} ${name}`); };
const until = async (predicate, timeout = 60000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await predicate()) return true; await new Promise(resolve => setTimeout(resolve, 1000)); }
  return false;
};

let token;
async function request(path, method = 'GET', body) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(base + path, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    // The unchanged production rate limit (200/min) can trip on back-to-back runs; wait for the window.
    if (response.status === 429 && attempt < 8) { await new Promise(resolve => setTimeout(resolve, 10000)); continue; }
    const text = await response.text();
    return { status: response.status, data: text ? JSON.parse(text) : null };
  }
}

const redis = new Redis(process.env.TEST_REDIS_URL, { maxRetriesPerRequest: null });
const queue = new Queue('device-polling', { connection: redis });
const ids = {};
const summary = {};
try {
  const login = await request('/api/auth/login', 'POST', { email: 'qa-admin@example.test', password: 'QA-local-2026!' });
  if (login.status !== 200) throw new Error(`QA administrator login failed: ${login.status}`);
  token = login.data.token;

  // ─── Simulator wiring (real SNMP) ──────────────────
  const walkLocal = ip => snmpWalk(ip, 'qa-lab', '1.0.8802.1.1.2.1.3.7.1.3', 1161, 'v2c').catch(() => []);
  const localA = await walkLocal(lab.A.ip), localB = await walkLocal(lab.B.ip), localC = await walkLocal(lab.C.ip);
  check('A exposes lldpLocPortTable named like its interfaces; B and C expose none', localA.map(row => String(row.value)).join(',') === 'GigabitEthernet0/1,GigabitEthernet0/2,GigabitEthernet0/3' && localB.length === 0 && localC.length === 0, { a: localA.map(row => row.oid), b: localB.length, c: localC.length });

  // ─── Fixtures: remove only this harness's devices, then recreate ──
  const previous = (await request('/api/devices?limit=200')).data.data.filter(device => device.tags?.includes(tag));
  for (const device of previous) await request(`/api/devices/${device.id}`, 'DELETE');
  for (const [key, spec] of Object.entries(lab)) {
    const created = await request('/api/devices', 'POST', { name: spec.name, ip: spec.ip, type: 'switch', tags: [tag, spec.mode], snmpVersion: 'v2c', snmpCommunity: 'qa-lab', snmpPort: 1161, pollingEnabled: true, pollingInterval: 30 });
    check(`${key}: device registered`, created.status === 201, { status: created.status, body: created.status === 201 ? undefined : created.data });
    ids[key] = created.data.id;
  }
  const keyOf = id => Object.keys(ids).find(key => ids[key] === id) ?? id;

  // ─── Poll so interfaces exist, then import them as ports ─────
  for (const [key, spec] of Object.entries(lab)) {
    await queue.add('qa-cabling-poll', { deviceId: ids[key] }, { removeOnComplete: true });
    const stored = await until(async () => ((await request(`/api/devices/${ids[key]}/interfaces`)).data ?? []).length >= spec.interfaces);
    check(`${key}: interfaces stored by poller`, stored);
    await request(`/api/devices/${ids[key]}`, 'PUT', { pollingEnabled: false });
    const synced = await request(`/api/cables/devices/${ids[key]}/ports/sync-interfaces`, 'POST');
    check(`${key}: interfaces imported as ports`, synced.status === 201 && synced.data.created === spec.interfaces, { status: synced.status, created: synced.data?.created });
  }

  // ─── LLDP discovery over real SNMP ─────────────────
  for (const key of Object.keys(lab)) {
    const run = await request('/api/discovery/run', 'POST', { deviceId: ids[key] });
    let job;
    const done = await until(async () => { job = (await request('/api/discovery/jobs')).data.data.find(item => item.id === run.data.jobId); return job?.state === 'completed' || job?.state === 'failed'; });
    check(`${key}: discovery completed with both neighbors and no errors`, done && job.state === 'completed' && job.result?.neighborsFound?.filter(neighbor => neighbor.discoveryMethod === 'lldp').length === 2 && job.result.errors.length === 0, { state: job?.state, error: job?.error, result: job?.result });
  }

  const graph = (await request('/api/topology/graph')).data;
  const edgeBetween = (from, to) => graph.edges.find(edge => edge.sourceDeviceId === ids[from] && edge.targetDeviceId === ids[to] && edge.discoveryMethod === 'lldp');
  const edgeAB = edgeBetween('A', 'B'), edgeBA = edgeBetween('B', 'A'), edgeBC = edgeBetween('B', 'C'), edgeAC = edgeBetween('A', 'C'), edgeCB = edgeBetween('C', 'B'), edgeCA = edgeBetween('C', 'A');
  const edgeDetail = edge => edge && { localPort: edge.localPort, localPortInferred: edge.localPortInferred, remotePort: edge.remotePort };
  check('Topology edges: all six LLDP edges persisted', [edgeAB, edgeBA, edgeBC, edgeAC, edgeCB, edgeCA].every(Boolean));
  check('(a) local-table: local port read from lldpLocPortTable, not inferred', edgeAB?.localPort === 'GigabitEthernet0/1' && edgeAB.localPortInferred === false && edgeAC?.localPort === 'GigabitEthernet0/3' && edgeAC.localPortInferred === false, { ab: edgeDetail(edgeAB), ac: edgeDetail(edgeAC) });
  check('(b) same-index: local port inferred from ifIndex, marked local_port_inferred', edgeBA?.localPort === 'Ethernet1' && edgeBA.localPortInferred === true && edgeBC?.localPort === 'Ethernet2' && edgeBC.localPortInferred === true, { ba: edgeDetail(edgeBA), bc: edgeDetail(edgeBC) });
  check('(c) different-index: shifted number resolves to the wrong interface and is marked inferred', edgeCB?.localPort === 'Ethernet4' && edgeCB.localPortInferred === true, edgeDetail(edgeCB));
  check('(c) different-index: number matching no interface leaves the local port unknown', edgeCA && !edgeCA.localPort && edgeCA.localPortInferred === false, edgeDetail(edgeCA));

  // ─── Suggestions ───────────────────────────────────
  const mine = new Set(Object.values(ids));
  const cablesOf = async status => {
    const seen = new Map();
    for (const key of Object.keys(ids)) for (const cable of (await request(`/api/cables?status=${status}&deviceId=${ids[key]}&limit=100`)).data.data) seen.set(cable.id, cable);
    return [...seen.values()].filter(cable => mine.has(cable.portA?.deviceId) && mine.has(cable.portB?.deviceId));
  };
  const label = cable => [`${keyOf(cable.portA.deviceId)}:${cable.portA.name}`, `${keyOf(cable.portB.deviceId)}:${cable.portB.name}`].sort().join(' <-> ');
  const pair = (a, aPort, b, bPort) => [`${a}:${aPort}`, `${b}:${bPort}`].sort().join(' <-> ');
  const L1 = pair('A', 'GigabitEthernet0/1', 'B', 'Ethernet1'), L2 = pair('B', 'Ethernet2', 'C', 'Ethernet1'), L3 = pair('A', 'GigabitEthernet0/3', 'C', 'Ethernet2');
  const wrong = pair('C', 'Ethernet4', 'B', 'Ethernet3'), truth = pair('C', 'Ethernet3', 'B', 'Ethernet3');

  const first = await request('/api/cables/suggestions/generate', 'POST');
  check('Suggestion generation succeeded', first.status === 201 && Boolean(first.data.runId), { status: first.status });
  const suggested = await cablesOf('suggested');
  const byPair = new Map(suggested.map(cable => [label(cable), cable]));
  summary.suggestions = Object.fromEntries([...byPair].map(([name, cable]) => [name, cable.source]));
  check('(a) local-table link A:Gi0/1<->B:Eth1 suggested with source lldp', byPair.get(L1)?.source === 'lldp', { suggestions: summary.suggestions });
  check('(a) local-table link A:Gi0/3<->C:Eth2 suggested with source lldp', byPair.get(L3)?.source === 'lldp', { suggestions: summary.suggestions });
  check('(b) same-index link B:Eth2<->C:Eth1 suggested with source lldp_inferred', byPair.get(L2)?.source === 'lldp_inferred', { suggestions: summary.suggestions });

  const unresolved = (first.data.unmatched ?? []).filter(item => mine.has(item.sourceDeviceId));
  const unknownLocal = unresolved.find(item => item.sourceDeviceId === ids.C && item.targetDeviceId === ids.A);
  const wrongCable = byPair.get(wrong);
  summary.wrongIndexOutcome = {
    shiftedPortToExistingInterface: wrongCable ? `lldp_inferred suggestion on wrong port (${wrong}; real link is ${truth})` : 'not suggested',
    portMatchingNoInterface: unknownLocal ? unknownLocal.reason : 'not flagged',
  };
  check('(c) shifted port number: wrong-port suggestion is lldp_inferred, never lldp', wrongCable ? wrongCable.source === 'lldp_inferred' : unresolved.some(item => item.sourceDeviceId === ids.C && item.targetDeviceId === ids.B && ['inferred_port_unresolved', 'local_port_unknown'].includes(item.reason)), summary.wrongIndexOutcome);
  check('(c) unknown port number is flagged local_port_unknown/inferred_port_unresolved', ['local_port_unknown', 'inferred_port_unresolved'].includes(unknownLocal?.reason), { unresolved });
  check('(c) the real port C:Ethernet3 never receives an lldp suggestion', !suggested.some(cable => cable.source === 'lldp' && [cable.portA, cable.portB].some(port => port.deviceId === ids.C && port.name === 'Ethernet3')));
  check('(c) lldp-sourced suggestions are exactly the two local-table links', suggested.filter(cable => cable.source === 'lldp').map(label).sort().join('|') === [L1, L3].sort().join('|'), { suggestions: summary.suggestions });

  const pairCount = async (status, name) => (await cablesOf(status)).filter(cable => label(cable) === name).length;
  check('(d) link reported from both ends creates exactly one suggestion', suggested.filter(cable => label(cable) === L1).length === 1 && edgeAB && edgeBA, { count: suggested.filter(cable => label(cable) === L1).length });
  check('Exactly four suggestions exist for the lab (L1, L2, L3 and the shifted-port one)', suggested.length === 4, { suggestions: summary.suggestions });
  check('Generation counts include these suggestions', first.data.created >= 4 && first.data.edges >= 6, { edges: first.data.edges, created: first.data.created, removed: first.data.removed });
  check('No conflicts reported for lab edges', !(first.data.conflicts ?? []).some(item => mine.has(item.sourceDeviceId)), { conflicts: first.data.conflicts });
  const firstRun = (await request(`/api/cables/suggestion-runs/${first.data.runId}`)).data;
  check('Stored run matches generation response', firstRun.id === first.data.runId && firstRun.edges === first.data.edges && firstRun.created === first.data.created && firstRun.removed === first.data.removed && firstRun.conflictCount === first.data.conflicts.length && firstRun.unmatchedCount === first.data.unmatched.length, { stored: { edges: firstRun.edges, created: firstRun.created, removed: firstRun.removed } });

  // ─── Approve / reject / regenerate ─────────────────
  const approved = await request(`/api/cables/${byPair.get(L1).id}/approve`, 'POST');
  check('Approving A:Gi0/1<->B:Eth1 confirms the cable', approved.status === 200 && approved.data.status === 'confirmed', { status: approved.status, cable: approved.data });
  const rejected = wrongCable ? await request(`/api/cables/${wrongCable.id}/reject`, 'POST') : { status: 0 };
  check('Rejecting the shifted-port suggestion succeeds', rejected.status === 200, { status: rejected.status });

  const second = await request('/api/cables/suggestions/generate', 'POST');
  check('Re-running generation creates nothing new', second.status === 201 && second.data.created === 0, { created: second.data?.created, removed: second.data?.removed });
  check('Re-run has no conflicts for lab edges', !(second.data.conflicts ?? []).some(item => mine.has(item.sourceDeviceId)), { conflicts: second.data.conflicts });
  check('Re-run still flags exactly the unknown-port edge as unmatched', (second.data.unmatched ?? []).filter(item => mine.has(item.sourceDeviceId)).length === 1 && second.data.unmatched.some(item => item.sourceDeviceId === ids.C && item.targetDeviceId === ids.A), { unmatched: second.data.unmatched?.filter(item => mine.has(item.sourceDeviceId)) });
  check('Approved link stays a single confirmed cable (no duplicate suggestion)', await pairCount('confirmed', L1) === 1 && await pairCount('suggested', L1) === 0 && await pairCount('rejected', L1) === 0);
  check('Rejected suggestion is not suggested again', await pairCount('suggested', wrong) === 0 && await pairCount('rejected', wrong) === 1);
  check('Untouched suggestions (L2, L3) remain single suggestions', await pairCount('suggested', L2) === 1 && await pairCount('suggested', L3) === 1);
  const latest = (await request('/api/cables/suggestion-runs/latest')).data.data;
  check('Latest suggestion run matches the re-run counts', latest?.id === second.data.runId && latest.edges === second.data.edges && latest.created === second.data.created && latest.removed === second.data.removed && latest.conflictCount === second.data.conflicts.length && latest.unmatchedCount === second.data.unmatched.length, { latest: latest && { id: latest.id, trigger: latest.trigger, edges: latest.edges, created: latest.created }, runId: second.data.runId });
} catch (error) { check('Cabling scenario completed', false, { error: error.message }); }
finally {
  for (const id of Object.values(ids)) await request(`/api/devices/${id}`, 'PUT', { pollingEnabled: false }).catch(() => {});
  await queue.close(); redis.disconnect();
  await writeFile(`${out}/cabling-results.json`, JSON.stringify({ generatedAt: new Date().toISOString(), passed: results.filter(result => result.passed).length, failed: results.filter(result => !result.passed).length, summary, results }, null, 2));
  process.exitCode = results.some(result => !result.passed) ? 1 : 0;
}
