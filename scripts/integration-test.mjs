import { createRequire } from 'node:module';
import { writeFile, mkdir } from 'node:fs/promises';
import http from 'node:http';
const require = createRequire(import.meta.url);
const postgres = require('postgres');
const { Queue } = require('bullmq');
const Redis = require('ioredis');
const { io } = require('socket.io-client');
if (!process.env.TEST_DATABASE_URL || !process.env.TEST_REDIS_URL) throw new Error('Provide disposable TEST_DATABASE_URL and TEST_REDIS_URL');
const databaseUrl = new URL(process.env.TEST_DATABASE_URL);
const base = process.env.TEST_API_URL ?? 'http://127.0.0.1:4000';
if (!['127.0.0.1', 'localhost'].includes(databaseUrl.hostname) || !['127.0.0.1', 'localhost'].includes(new URL(base).hostname)) throw new Error('Integration fixtures require local disposable services');
const db = postgres(process.env.TEST_DATABASE_URL);
if ((await db`select id from users limit 1`).length) { await db.end(); throw new Error('Integration test requires an empty database'); }
const out = process.env.TEST_OUTPUT_DIR ?? '/tmp/netpulse-integration';
await mkdir(out, {recursive: true});
const results = [];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function redact(value) {
  if (typeof value === 'string') return value.replace(/([?&]token=)[^&\s]+/g, '$1[REDACTED]');
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v]) => [k, /token|^key$|rawKey|keyHash|passwordHash|apiKey|authKey|privKey|snmpCommunity/i.test(k) ? '[REDACTED]' : redact(v)]));
  return value;
}
async function request(path, method = 'GET', body, token) {
  for (let attempt = 0; ; attempt += 1) {
    const r = await fetch(base + path, { method, headers: { ...(body !== undefined ? {'Content-Type':'application/json'} : {}), ...(token ? {Authorization: `Bearer ${token}`} : {}) }, ...(body !== undefined ? {body:JSON.stringify(body)} : {}) });
    // The unchanged production rate limit (200/min) can trip across back-to-back suites; wait for the window.
    if (r.status === 429 && attempt < 8) { await delay(10000); continue; }
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return {status:r.status, data};
  }
}
function check(name, actual, predicate, expected) {
  const passed = Boolean(predicate(actual));
  results.push({name, passed, expected, actual:redact(actual)});
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name}`);
  return actual;
}
let aiCalls = 0, webhookCalls = 0;
const mock = http.createServer(async (req,res) => {
  let raw=''; for await (const chunk of req) raw += chunk;
  if (req.url === '/webhook-fail') { webhookCalls++; res.writeHead(503, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'intentional QA rejection'})); return; }
  if (req.url === '/webhook-ok') { webhookCalls++; res.writeHead(200, {'Content-Type':'application/json'}); res.end('{}'); return; }
  aiCalls++;
  const body = JSON.parse(raw || '{}');
  const system = body.messages?.find(m => m.role === 'system')?.content || '';
  const text = system.includes('database expert') ? JSON.stringify({type:'sql',sql:'SELECT id, name, status FROM devices ORDER BY name',explanation:'QA deterministic query'}) : system.includes('root cause analysis') ? JSON.stringify({rootCause:'QA simulated CPU load',confidence:95,affectedScope:['QA Router A'],remediation:['Inspect load'],urgency:'high',summary:'QA RCA from local provider'}) : 'OK QA local response';
  res.writeHead(200, {'Content-Type':'application/json'}); res.end(JSON.stringify({choices:[{message:{content:text}}]}));
});
await new Promise(resolve => mock.listen(14567, '127.0.0.1', resolve));
const health = await request('/api/health');
check('Health endpoint', health, r=>r.status===200, '200');
check('Unauthenticated devices denied', await request('/api/devices'), r=>r.status===401, '401');
check('Fresh database needs setup', await request('/api/setup/status'), r=>r.data.needsSetup===true, 'needsSetup true');
const init = await request('/api/setup/init','POST',{email:'qa-admin@example.test',password:'QA-local-2026!',name:'QA Administrator',siteName:'NetPulse QA'});
check('Initial setup creates super admin', init, r=>r.status===201&&r.data.user.role==='super_admin', '201 super_admin');
const admin = init.data.token;
check('Repeated setup blocked', await request('/api/setup/init','POST',{email:'qa-admin@example.test',password:'QA-local-2026!',name:'Repeated'},admin), r=>r.status===403, '403');
check('Invalid login rejected', await request('/api/auth/login','POST',{email:'qa-admin@example.test',password:'wrong'}),r=>r.status===401,'401');
check('Valid login works', await request('/api/auth/login','POST',{email:'qa-admin@example.test',password:'QA-local-2026!'}),r=>r.status===200,'200');
check('Empty device body returns client validation error',await request('/api/devices','POST',{},admin),r=>r.status===400,'400');
const [group] = await db`insert into device_groups (name) values ('QA Group A') returning id`;
const a = (await request('/api/devices','POST',{name:'QA Router A',ip:'127.0.0.1',type:'router',groupId:group.id,pollingEnabled:false,latitude:37.5665,longitude:126.978},admin)).data;
const b = (await request('/api/devices','POST',{name:'QA Switch B',ip:'192.0.2.2',type:'switch',pollingEnabled:false,snmpVersion:'v3',snmpV3Config:{username:'qa',securityLevel:'authPriv',authProtocol:'SHA',authKey:'qa-test-secret',privProtocol:'AES',privKey:'qa-private-secret'}},admin)).data;
check('Create and read device',await request(`/api/devices/${a.id}`,'GET',undefined,admin),r=>r.status===200&&r.data.name==='QA Router A','200 matching device');
check('Invalid IP and coordinates rejected',await request('/api/devices','POST',{name:'QA Invalid','ip':'not-an-ip',latitude:999,longitude:999,pollingEnabled:false},admin),r=>r.status===400,'400');
const live = (await request('/api/devices','POST',{name:'QA Live Loopback',ip:'127.0.0.1',pollingInterval:30,pollingEnabled:true},admin)).data;
await db`update devices set status='up' where id in (${a.id},${b.id})`;
for (let i=1;i<=52;i++) await db`insert into devices (name,ip,type,polling_enabled) values (${`QA Extra ${String(i).padStart(2,'0')}`},${`192.0.2.${i+10}`},'server',false)`;
for (let i=0;i<13;i++) {
  const ts = new Date(Date.now()-(12-i)*5*60000);
  await db`insert into metrics (device_id,metric_name,value,timestamp) values (${a.id},'cpu',${i===12?99:20+i/10},${ts}),(${a.id},'ping',${i<6?0:1},${ts}),(${a.id},'bandwidth_in',1000000,${ts}),(${a.id},'bandwidth_out',500000,${ts}),(${b.id},'cpu',40,${ts})`;
}
await db`insert into interfaces (device_id,if_index,name,status,in_bps,out_bps) values (${a.id},1,'eth0','up',1000000,500000)`;
const [incidentA] = await db`insert into incidents (device_id,severity,title,metric_name,metric_value) values (${a.id},'high','QA CPU incident A','cpu',99) returning id`;
const [incidentB] = await db`insert into incidents (device_id,severity,title,metric_name,metric_value) values (${b.id},'critical','QA Hidden incident B','cpu',90) returning id`;
await db`insert into incident_events (incident_id,type,message) values (${incidentA.id},'created','QA initial event')`;
async function inviteUser(email, role, scope, allowedDeviceIds=[],allowedGroupIds=[]) {
  const invitation = await request('/api/setup/invite','POST',{email,role,scope,allowedDeviceIds,allowedGroupIds},admin);
  const accepted = await request('/api/setup/invite/accept','POST',{token:invitation.data.invitation.token,email,password:'QA-local-2026!',name:`QA ${role}`});
  return {...accepted.data,inviteUrl:invitation.data.inviteUrl};
}
const viewer = await inviteUser('qa-viewer@example.test','viewer','restricted',[a.id]);
const operator = await inviteUser('qa-operator@example.test','operator','restricted',[a.id]);
const groupViewer = await inviteUser('qa-group-viewer@example.test','viewer','restricted',[],[group.id]);
check('Restricted list excludes hidden device',await request('/api/devices','GET',undefined,viewer.token),r=>r.status===200&&r.data.data.length===1&&r.data.data[0].id===a.id,'only allowed A');
check('Restricted detail denies hidden device',await request(`/api/devices/${b.id}`,'GET',undefined,viewer.token),r=>r.status===403||r.status===404,'403 or 404');
check('Restricted metrics deny hidden device',await request(`/api/devices/${b.id}/metrics`,'GET',undefined,viewer.token),r=>r.status===403||r.status===404,'403 or 404');
check('Restricted dashboard excludes hidden resources',await request('/api/dashboard/summary','GET',undefined,viewer.token),r=>Number(r.data.devices.total)===1,'total devices 1');
check('Restricted incident detail denied',await request(`/api/incidents/${incidentB.id}`,'GET',undefined,viewer.token),r=>r.status===403||r.status===404,'403 or 404');
check('Group scope includes incident of group device',await request('/api/incidents','GET',undefined,groupViewer.token),r=>r.data.data.some(i=>i.id===incidentA.id),'allowed group incident A');
check('Viewer device write blocked',await request(`/api/devices/${a.id}`,'PUT',{location:'viewer edit'},viewer.token),r=>r.status===403,'403');
check('Restricted operator cannot edit hidden device',await request(`/api/devices/${b.id}`,'PUT',{location:'QA unauthorized edit'},operator.token),r=>r.status===403||r.status===404,'403 or 404');
check('SNMP secrets hidden from viewer response',await request(`/api/devices/${b.id}`,'GET',undefined,viewer.token),r=>!r.data.snmpV3Config?.authKey,'no authKey');
check('Authorized admin responses also omit SNMP secrets',await request(`/api/devices/${b.id}`,'GET',undefined,admin),r=>r.status===200&&r.data.snmpV3Config?.authKeyConfigured===true&&!r.data.snmpV3Config?.authKey&&!r.data.snmpV3Config?.privKey,'configured flags without credentials');
const boundInvite=await request('/api/setup/invite','POST',{email:'qa-bound@example.test',role:'viewer'},admin);
check('Invitation links target the implemented web route',boundInvite,r=>new URL(r.data.inviteUrl).pathname==='/invite'&&new URL(r.data.inviteUrl).searchParams.get('token')===r.data.invitation.token,'/invite?token=...');
check('Email-bound invite rejects another email',await request('/api/setup/invite/accept','POST',{token:boundInvite.data.invitation.token,email:'qa-wrong@example.test',password:'QA-local-2026!',name:'QA Wrong'}),r=>r.status===400,'400');
check('Rejected email does not consume the invitation',await request('/api/setup/invite/accept','POST',{token:boundInvite.data.invitation.token,email:'qa-bound@example.test',password:'QA-local-2026!',name:'QA Bound'}),r=>r.status===201,'201');
check('An invitation cannot be accepted twice',await request('/api/setup/invite/accept','POST',{token:boundInvite.data.invitation.token,email:'qa-bound@example.test',password:'QA-local-2026!',name:'QA Bound'}),r=>r.status===400||r.status===410,'400 or 410');
const snapshot = (await request('/api/config-snapshots','POST',{deviceId:b.id,configText:'hostname qa-b\ninterface eth0'},admin)).data;
check('Restricted snapshot detail denied',await request(`/api/config-snapshots/${snapshot.id}`,'GET',undefined,viewer.token),r=>r.status===403||r.status===404,'403 or 404');
check('Snapshot diff API works',await request('/api/config-snapshots','POST',{deviceId:b.id,configText:'hostname qa-b\ninterface eth1'},admin),r=>r.status===201&&r.data.diff.includes('eth1'),'201 diff contains eth1');
const socket = io(base,{path:'/ws',auth:{token:viewer.token},transports:['websocket']});
await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('connect_error',reject);setTimeout(()=>reject(new Error('Socket timeout')),5000)});
const received = [];
socket.on('incident:updated',event=>received.push(event));
check('Restricted viewer cannot acknowledge hidden incident',await request(`/api/incidents/${incidentB.id}/acknowledge`,'POST',{},viewer.token),r=>r.status===403||r.status===404,'403 or 404');
await request(`/api/incidents/${incidentB.id}/acknowledge`,'POST',undefined,admin);
await delay(200);
check('WebSocket keeps hidden incident private',{received:received.map(e=>({id:e.id,title:e.title}))},r=>!r.received.some(e=>e.id===incidentB.id),'no event for B');
socket.disconnect();
check('Incident comment works',await request(`/api/incidents/${incidentA.id}/comments`,'POST',{message:'QA API comment'},admin),r=>r.status===200&&r.data.type==='comment','200 comment');
check('Incident AI button invokes real analysis',await request(`/api/incidents/${incidentA.id}/ai-analysis`,'POST',{},admin),r=>r.status!==200||!String(r.data.aiRca).includes('pending'),'real RCA or unavailable error');
check('AI without provider reports unavailable',await request('/api/ai/query','POST',{query:'List devices'},admin),r=>r.status===503,'503');
const provider=(await request('/api/ai/providers','POST',{name:'QA Local AI',type:'custom',apiKey:'QA-test-only',baseUrl:'http://127.0.0.1:14567/ai',isDefault:true},admin)).data;
check('Custom AI provider connection works',await request(`/api/ai/providers/${provider.id}/test`,'POST',{},admin),r=>r.status===200&&r.data.ok,'200 ok true');
check('AI SQL query executes',await request('/api/ai/query','POST',{query:'List devices'},admin),r=>r.status===200&&r.data.type==='data'&&r.data.data.length>0,'200 data rows');
check('Restricted AI query excludes hidden devices',await request('/api/ai/query','POST',{query:'List devices'},viewer.token),r=>r.status===403||(r.status===200&&!r.data.data.some(d=>d.id===b.id)),'denied or only allowed rows');
check('AI chat responds',await request('/api/ai/chat','POST',{incidentId:incidentA.id,message:'QA question'},admin),r=>r.status===200&&typeof r.data.response==='string' && r.data.response.length>0,'200 response text');
check('Real RCA route uses provider',await request(`/api/ai/rca/${incidentA.id}`,'POST',{},admin),r=>r.status===200&&r.data.rca.summary==='QA RCA from local provider','200 QA RCA');
check('Profile phone persists',await request('/api/auth/profile','PUT',{name:'QA Administrator',phone:'+82-10-0000-0000'},admin),r=>r.status===200,'200');
check('Profile phone roundtrip',await request('/api/auth/me','GET',undefined,admin),r=>r.data.phone==='+82-10-0000-0000','saved phone');
check('API key create works',await request('/api/api-keys','POST',{name:'QA Integration'},admin),r=>r.status===201&&typeof r.data.key==='string','201 raw key once');
const rawKeyResult = await request('/api/api-keys','POST',{name:'QA Auth Check'},admin);
check('Generated API key authenticates API',await request('/api/devices','GET',undefined,rawKeyResult.data.key),r=>r.status===200,'200 with generated key');
check('API key expiry validates date',await request('/api/api-keys','POST',{name:'QA Invalid Expiry',expiresAt:'bad-date'},admin),r=>r.status===400,'400');
const availability=(await request('/api/reports/generate','POST',{type:'availability',period:'daily',deviceIds:[a.id]},admin));
check('Availability report uses ping history',availability,r=>Math.abs(Number(r.data.content?.availability?.find(d=>d.id===a.id)?.uptime_pct)-(7/13*100))<0.01,'53.85 percent from 7 of 13 successful pings');
check('Report deviceIds scope applied',availability,r=>r.data.content.availability.length===1&&r.data.content.availability[0].id===a.id,'only A');
check('Performance report generates',await request('/api/reports/generate','POST',{type:'performance',period:'weekly'},admin),r=>r.status===201&&r.data.content.performance.length>0,'201 data');
check('Alert summary generates',await request('/api/reports/generate','POST',{type:'alert_summary'},admin),r=>r.status===201&&r.data.content.alertSummary.length>0,'201 data');
check('AI narrative uses configured provider or errors',await request('/api/reports/generate','POST',{type:'ai_narrative'},admin),r=>r.status!==201||Boolean(r.data.aiSummary),'nonempty narrative or unavailable error');
check('Reports list follows web contract',await request('/api/reports','GET',undefined,admin),r=>Array.isArray(r.data.data)&&r.data.pagination,'{data,pagination}');
const okChannel=(await request('/api/notifications/channels','POST',{name:'QA Webhook Success',type:'webhook',config:{url:'http://127.0.0.1:14567/webhook-ok'}},admin)).data;
check('Invalid notification transport rejected before saving',await request('/api/notifications/channels','POST',{name:'QA Invalid Webhook',type:'webhook',config:{url:'ftp://example.test/upload'}},admin),r=>r.status===400,'400');
const badChannel=(await request('/api/notifications/channels','POST',{name:'QA Webhook Disabled Failure',type:'webhook',enabled:false,config:{url:'http://127.0.0.1:14567/webhook-fail'}},admin)).data;
check('Webhook success test reaches local receiver',await request(`/api/notifications/test/${okChannel.id}`,'POST',{},admin),r=>r.status===200&&webhookCalls===1,'200 one request');
check('Webhook non-2xx test reports failure',await request(`/api/notifications/test/${badChannel.id}`,'POST',{},admin),r=>r.status>=400,'error for downstream 503');
check('Channel tests logged in history',await request('/api/notifications/history','GET',undefined,admin),r=>Array.isArray(r.data.data)&&r.data.data.length>=2,'at least 2 recorded dispatches');
await db`insert into notifications (incident_id,channel_id,channel_type,status,sent_at,payload) values (${incidentA.id},${okChannel.id},'webhook','sent',now(),'{}'::jsonb)`;
check('Notification history follows web contract',await request('/api/notifications/history','GET',undefined,admin),r=>Array.isArray(r.data.data)&&r.data.pagination,'{data,pagination}');
check('Maintenance create works',await request('/api/maintenance-windows','POST',{name:'QA Active Maintenance',deviceIds:[a.id],startAt:new Date(Date.now()-60000).toISOString(),endAt:new Date(Date.now()+3600000).toISOString()},admin),r=>r.status===201,'201');
check('Maintenance rejects reversed time range',await request('/api/maintenance-windows','POST',{name:'QA Reversed',startAt:new Date(Date.now()+3600000).toISOString(),endAt:new Date().toISOString()},admin),r=>r.status===400,'400');
check('Maintenance validates cron expression',await request('/api/maintenance-windows','POST',{name:'QA Bad Cron',startAt:new Date().toISOString(),endAt:new Date(Date.now()+3600000).toISOString(),recurring:true,cronExpression:'not cron'},admin),r=>r.status===400,'400');
check('Active maintenance returns scoped window',await request('/api/maintenance-windows/active','GET',undefined,admin),r=>r.status===200&&r.data.some(w=>w.name==='QA Active Maintenance'),'200 active window');
check('Alert rule creation works',await request('/api/alert-rules','POST',{name:'QA CPU Rule',deviceId:a.id,metricName:'cpu',operator:'>',threshold:80,severity:'high',flapThreshold:1,channels:[okChannel.id],escalationMinutes:1,escalationChannels:[okChannel.id],runbookUrl:'https://example.test/runbook'},admin),r=>r.status===201,'201');
const dashboards=(await request('/api/dashboards','POST',{name:'QA Widgets Dashboard',widgets:[{widgetType:'metric',config:{deviceId:a.id,metric:'cpu'}}]},admin));
check('Dashboard widgets saved',await request(`/api/dashboards/${dashboards.data.id}`,'GET',undefined,admin),r=>r.status===200&&r.data.widgets.length===1,'200 widget present');
check('Bodyless dashboard duplicate works',await request(`/api/dashboards/${dashboards.data.id}/duplicate`,'POST',undefined,admin),r=>r.status===201,'201');
check('Dashboard edits persist configured widgets',await request(`/api/dashboards/${dashboards.data.id}`,'PUT',{name:'QA Widgets Dashboard',isDefault:true,widgets:[{widgetType:'text',config:{title:'QA Notes',text:'Verified widget content'},gridPosition:{colSpan:12,order:0}},{widgetType:'metric',config:{deviceId:a.id,metric:'cpu'},gridPosition:{colSpan:6,order:1}}]},admin),r=>r.status===200,'200');
check('Default dashboard is a working route',await request('/api/dashboards/default','GET',undefined,admin),r=>r.status===200&&r.data.dashboard.id===dashboards.data.id&&r.data.dashboard.widgets.length===2,'default with 2 widgets');
check('Unsupported dashboard widget rejected',await request('/api/dashboards','POST',{name:'QA Invalid Widget',widgets:[{widgetType:'unsupported'}]},admin),r=>r.status===400,'400');
// ─── PR-F racks: full/left/right slots, unit moves and rack duplication ───
const slotRack=(await request('/api/racks','POST',{name:'QA Slot Rack',site:'PRF',room:'F1',totalUnits:8},admin)).data;
check('Restricted operator cannot create racks',await request('/api/racks','POST',{name:'QA Denied Rack'},operator.token),r=>r.status===403&&r.data.error==='Full scope required','403 full scope');
check('Rack create works',slotRack,r=>r.name==='QA Slot Rack'&&r.totalUnits===8,'rack row');
async function placeUnit(body,token=admin){return request(`/api/racks/${slotRack.id}/units`,'POST',body,token);}
const leftU2=await placeUnit({kind:'device',deviceId:a.id,startUnit:2,slot:'left',face:'front'});
const leftUnitId=leftU2.data.id;
check('Half-width left placement persists its slot',await request(`/api/racks/${slotRack.id}`,'GET',undefined,admin),r=>r.data.units.some(u=>u.slot==='left'&&u.startUnit===2&&u.kind==='device'&&u.deviceName==='QA Router A'),'left unit kept');
check('Right half coexists with left on the same U and face',await placeUnit({kind:'pdu',label:'Right PDU',startUnit:2,slot:'right',face:'front'}),r=>r.status===201,'201 coexistence');
const matrixCalls=[await placeUnit({kind:'pdu',label:'Full U2 front',startUnit:2,slot:'full',face:'front'}),await placeUnit({kind:'pdu',label:'Left U2 again',startUnit:2,slot:'left',face:'front'}),await placeUnit({kind:'pdu',label:'Right U2 again',startUnit:2,slot:'right',face:'front'}),await placeUnit({kind:'pdu',label:'Full U2 both faces',startUnit:2,slot:'full',face:'both'})];
check('Slot conflict matrix: both halves occupied, any overlap rejected',matrixCalls,r=>r[0].status===409&&r[1].status===409&&r[2].status===409&&r[3].status===409,'409/409/409/409');
check('Sides are independent per face',await placeUnit({kind:'pdu',label:'Rear half',startUnit:2,slot:'right',face:'rear'}),r=>r.status===201,'201 rear half');
const multiFull=await placeUnit({kind:'pdu',label:'Multi full',startUnit:5,heightUnits:2,slot:'full',face:'front'});
const multiClash=await placeUnit({kind:'pdu',label:'Multi left clash',startUnit:6,slot:'left',face:'front'});
const multiFree=await placeUnit({kind:'pdu',label:'Multi left free',startUnit:7,slot:'left',face:'front'});
check('Multi-unit full spans cover both halves across their range',await Promise.all([multiFull,multiClash,multiFree]),r=>r[0].status===201&&r[1].status===409&&r[2].status===201,'201/409/201');
check('Placement beyond rack height is rejected',await placeUnit({kind:'pdu',label:'Too tall',startUnit:8,heightUnits:2,face:'front'}),r=>r.status===400&&r.data.error==='Placement exceeds the rack height of 8U','400 height');
const moved=(await request(`/api/racks/units/${leftUnitId}`,'PUT',{startUnit:1},admin)).data;
check('Unit move keeps face and slot when only start_unit changes',await request(`/api/racks/${slotRack.id}`,'GET',undefined,admin),r=>{const u=r.data.units.find(x=>x.id===leftUnitId);return moved.startUnit===1&&u.slot==='left'&&u.face==='front'&&u.startUnit===1;},'moved to U1');
const reservedUnit=(await placeUnit({kind:'reserved',label:'Reserved space',startUnit:3,slot:'full',face:'front'})).data;
check('Reserved kind is placeable and stored',reservedUnit,r=>r.kind==='reserved'&&r.slot==='full','201 reserved');
const moveConflict=await request(`/api/racks/units/${leftUnitId}`,'PUT',{startUnit:3},admin);
check('Moving into occupied space reports the occupied U',moveConflict,r=>r.status===409&&r.data.error==='Unit 3 is already occupied','409 occupied message');
check('Unit update without slot keeps the current slot',await request(`/api/racks/units/${leftUnitId}`,'PUT',{startUnit:4},admin),r=>r.status===200&&r.data.slot==='left','slot preserved');
const [raceWin,raceLose]=await Promise.all([
  placeUnit({kind:'pdu',label:'Race Winner',startUnit:7,slot:'right',face:'front'}),
  placeUnit({kind:'pdu',label:'Race Loser',startUnit:7,slot:'right',face:'front'}),
]);
check('Concurrent placements of one free half admit exactly one',await Promise.all([raceWin,raceLose]),r=>[r[0].status,r[1].status].sort((a,b)=>a-b).join('/')==='201/409'&&r[0].status!==r[1].status,'one 201, one 409');
const csvConflict='rack,site,room,start_unit,face,slot,kind,device,label\nQA Slot Rack,PRF,F1,3,front,left,pdu,,CSV Clash\nQA Slot Rack,PRF,F1,1,front,right,pdu,,CSV Right\n';
const csvPreview=await request('/api/rack-import/preview','POST',{kind:'placements',csv:csvConflict},admin);
const csvRejected=await request('/api/rack-import/commit','POST',{kind:'placements',csv:csvConflict},admin);
check('CSV slot column detects half-slot clashes and free halves',await Promise.all([csvPreview,csvRejected]),r=>r[0].status===200&&r[0].data.summary.error===1&&r[0].data.summary.create===1&&r[0].data.rows[0].message==='Unit 3 is already occupied'&&r[1].status===409&&r[1].data.error==='The import contains errors. Run Preview again to review them.','30 line conflict, 31 line free');
const csvDefault='rack,site,room,start_unit,face,kind,device,label\nQA Slot Rack,PRF,F1,1,rear,pdu,,CSV Rear Full\n';
const csvDefaultCommit=await request('/api/rack-import/commit','POST',{kind:'placements',csv:csvDefault},admin);
check('CSV rows without a slot column import as full placements',csvDefaultCommit,r=>r.status===200&&r.data.created===1,'created 1 default full');
// ─── PR-F racks: duplication keeps passives and pairs, managed seats become reservations, no cables ───
const panelUnit=(await placeUnit({kind:'patch_panel',label:'PP',startUnit:1,slot:'full',face:'front'})).data;
check('Patch panel ports come in paired front/rear rows',await request(`/api/racks/units/${panelUnit.id}/patch-panel-ports`,'POST',{count:2},admin),r=>r.status===201&&r.data.created===4,'created 4 ports');
check('Managed second device placement',await placeUnit({kind:'device',deviceId:b.id,startUnit:8,slot:'full',face:'front'}),r=>r.status===201,'201');
const cableCsv='a_device,a_port,b_device,b_port,label_id\npanel:PP,1F,QA Switch B,Gi1,PRF-CABLE\n';
const cableCommit=await request('/api/rack-import/commit','POST',{kind:'cables',csv:cableCsv},admin);
check('In-rack cable exists before duplication',cableCommit,r=>r.status===200&&r.data.created===1,'in-rack cable created');
const dup=(await request(`/api/racks/${slotRack.id}/duplicate`,'POST',{name:'QA Slot Rack Copy'},admin)).data;
check('Rack duplicate copies units, ports and no cables',dup,r=>r.rack&&typeof r.units==='number'&&r.units===10&&r.ports===4&&r.cables===0,'duplicate summary with cables 0');
const dupDetail=await request(`/api/racks/${dup.rack.id}`,'GET',undefined,admin);
check('Duplicated managed devices become anonymous reservations',dupDetail,r=>{
  const reserved=r.data.units.filter(u=>u.kind==='reserved');
  return reserved.length===3
    && [4,8].every(start=>reserved.some(u=>u.startUnit===start&&u.label===null&&u.deviceId===null&&u.deviceName===null))
    && reserved.some(u=>u.startUnit===3&&u.label==='Reserved space'&&r.data.units.every(x=>x.deviceId===null));
},'manual reservation keeps its label, converted seats are anonymous');
check('Duplicated passives keep labels and geometry',dupDetail,r=>r.data.units.some(u=>u.kind==='patch_panel'&&u.label==='PP'&&u.startUnit===1&&u.slot==='full')&&r.data.units.some(u=>u.kind==='pdu'&&u.label==='Right PDU'&&u.slot==='right')&&r.data.units.some(u=>u.kind==='pdu'&&u.label==='CSV Rear Full'&&u.face==='rear'),'labels preserved');
const originalDetail=await request(`/api/racks/${slotRack.id}`,'GET',undefined,admin);
check('Original rack keeps its managed placements and reservations',originalDetail,r=>r.data.units.some(u=>u.deviceId===a.id&&u.slot==='left')&&r.data.units.some(u=>u.deviceId===b.id&&u.slot==='full')&&r.data.units.some(u=>u.kind==='reserved'&&u.label==='Reserved space'),'original untouched');
const newPortIds=(await db`select id from device_ports where rack_unit_id in (select id from rack_units where rack_id=${dup.rack.id} and kind='patch_panel')`).map(r=>r.id);
const newCables=await db`select id from cables where port_a_id = any(${newPortIds}) or port_b_id = any(${newPortIds})`;
const pairRows=await db`select count(*)::int as n, count(paired_port_id)::int as paired from device_ports where id = any(${newPortIds})`;
check('Duplicated panel carries ports with front/rear pairs inside the copy',pairRows,r=>r.length===1&&r[0].n===4&&r[0].paired===4,'4 duplicated ports all paired');
check('No cable record references duplicated panel ports',newCables,r=>r.length===0,'0 cables through copied panel');
const oldPairCount=await db`select count(*)::int as n from device_ports p join device_ports q on q.id = p.paired_port_id where p.rack_unit_id = ${panelUnit.id}`;
const originalCables=await db`select count(*)::int as n from cables c join device_ports p on p.id = c.port_a_id or p.id = c.port_b_id where p.rack_unit_id = ${panelUnit.id}`;
const newPairsOk=await db`select count(*)::int as n from device_ports p join device_ports q on q.id = p.paired_port_id where p.id = any(${newPortIds}) and q.id = any(${newPortIds})`;
check('Front/rear pairs re-map to the copy ports only',await Promise.all([oldPairCount,newPairsOk]),r=>r[0][0].n===4&&r[1][0].n===4,'4 old pairs intact and 4 new internal pairs');
check('The original cable through the original panel remains',originalCables,r=>r.length===1&&r[0].n===1,'1 original cable preserved');
const dupConflict=await request(`/api/racks/${slotRack.id}/duplicate`,'POST',{name:'QA Slot Rack Copy'},admin);
check('Duplicate name must stay unique in site and room',dupConflict,r=>r.status===409&&r.data.error==='A rack with this name already exists in the same site and room','409 duplicate name');
check('Duplicate still writes an audit trail',await request('/api/audit-logs?limit=100','GET',undefined,admin),r=>r.data.data.some(e=>e.action==='rack.duplicate'&&e.resourceId===dup.rack.id&&e.details.cables===0),'rack.duplicate audit');
check('Topology position API works',await request('/api/topology/positions','PUT',[{deviceId:a.id,x:10,y:20}],admin),r=>r.status===200&&r.data.data[0].x===10,'200 stored position');
check('Metrics query works',await request(`/api/metrics?deviceId=${a.id}&metric=cpu&bucket=5%20minutes`,'GET',undefined,admin),r=>r.status===200&&r.data.data.length>0,'200 metrics');
check('Anomaly API detects fixture outlier',await request(`/api/metrics/anomalies?deviceId=${a.id}&metric=cpu`,'GET',undefined,admin),r=>r.status===200&&r.data.data.some(x=>x.is_anomaly),'200 outlier present');
check('Prediction API follows renderer contract',await request(`/api/metrics/predict?deviceId=${a.id}&metric=cpu&threshold=90`,'GET',undefined,admin),r=>r.status===200 && ('prediction' in r.data),'prediction object or null with explanation');
check('Invalid metric date returns client error',await request(`/api/metrics?deviceId=${a.id}&metric=cpu&from=bad-date`,'GET',undefined,admin),r=>r.status===400,'400');
check('Pagination rejects negative page',await request('/api/devices?page=-1','GET',undefined,admin),r=>r.status===400,'400');
const disposable=await inviteUser('qa-deleted@example.test','viewer','all');
await request('/api/auth/profile','PUT',{name:'QA Disposable Updated'},disposable.token);
check('User deletion preserves audit references',await request(`/api/setup/users/${disposable.user.id}`,'DELETE',undefined,admin),r=>r.status===200,'200 despite linked audit history');
check('Deleted user token denied',await request('/api/devices','GET',undefined,disposable.token),r=>r.status===401,'401');
await db`update users set enabled=false where id=${viewer.user.id}`;
check('Disabled user cannot login',await request('/api/auth/login','POST',{email:'qa-viewer@example.test',password:'QA-local-2026!'}),r=>r.status===401||r.status===403,'401 or 403');
await db`update users set enabled=true where id=${viewer.user.id}`;
await db`update users set role='viewer' where id=${operator.user.id}`;
check('Role downgrade enforced for existing token',await request(`/api/devices/${a.id}`,'PUT',{location:'QA stale operator'},operator.token),r=>r.status===403,'403');
await db`update users set role='operator' where id=${operator.user.id}`;
const redis=new Redis(process.env.TEST_REDIS_URL,{maxRetriesPerRequest:null});
const pollQueue=new Queue('device-polling',{connection:redis});
const metricQueue=new Queue('metric-events',{connection:redis});
check('New enabled device scheduled without server restart',{jobs:await pollQueue.getRepeatableJobs()},r=>r.jobs.some(j=>j.id?.includes(live.id)||j.name?.includes(live.id)),'repeatable job for live device');
await metricQueue.add('evaluate',{deviceId:a.id,metricName:'cpu',value:99,timestamp:new Date().toISOString()});
await delay(500);
check('Default startup runs threshold consumer',{counts:await metricQueue.getJobCounts('waiting','completed'),workers:await metricQueue.getWorkers()},r=>r.workers.length>0&&r.counts.completed>0,'worker processes queued event');
await pollQueue.close(); await metricQueue.close(); redis.disconnect();
const audit=await request('/api/audit-logs?limit=200','GET',undefined,admin);
check('Audit logs include API key mutations',audit,r=>r.data.data.some(e=>e.resource==='api-key'),'API key create audit');
check('Audit logs include dashboard mutations',audit,r=>r.data.data.some(e=>e.resource==='dashboard'),'dashboard create audit');
check('Audit logs include AI provider mutations',audit,r=>r.data.data.some(e=>e.resource==='ai-provider'),'provider create audit');
check('Audit details redact SNMP and AI credentials',audit,r=>!JSON.stringify(r.data).includes('qa-test-secret')&&!JSON.stringify(r.data).includes('qa-private-secret')&&!JSON.stringify(r.data).includes('QA-test-only'),'no fixture credential values');
const account=await inviteUser('qa-account-lifecycle@example.test','operator','all');
const accountKey=(await request('/api/api-keys','POST',{name:'QA Scope Key'},account.token)).data;
check('Account scope changes revoke existing JWT',await request(`/api/setup/users/${account.user.id}`,'PUT',{scope:'restricted',allowedDeviceIds:[a.id],allowedGroupIds:[]},admin),r=>r.status===200,'200');
check('Old session rejected after account update',await request('/api/devices','GET',undefined,account.token),r=>r.status===401,'401');
const scopedAccount=(await request('/api/auth/login','POST',{email:'qa-account-lifecycle@example.test',password:'QA-local-2026!'})).data;
check('API keys use the current account scope',await request('/api/devices','GET',undefined,accountKey.key),r=>r.status===200&&r.data.data.length===1&&r.data.data[0].id===a.id,'only A');
const lifecycleSocket=io(base,{path:'/ws',auth:{token:scopedAccount.token},transports:['websocket']});
await new Promise((resolve,reject)=>{lifecycleSocket.once('connect',resolve);lifecycleSocket.once('connect_error',reject);setTimeout(()=>reject(new Error('Socket timeout')),5000);});
await request(`/api/setup/users/${account.user.id}`,'PUT',{enabled:false},admin);
check('Disabled account API key rejected',await request('/api/devices','GET',undefined,accountKey.key),r=>r.status===401,'401');
await request(`/api/incidents/${incidentA.id}/comments`,'POST',{message:'QA triggers revoked socket check'},admin);
await delay(300);
check('Disabled account socket disconnected',{connected:lifecycleSocket.connected},r=>r.connected===false,'disconnected');lifecycleSocket.disconnect();
await request(`/api/setup/users/${account.user.id}`,'PUT',{enabled:true,role:'viewer'},admin);
const refreshed=(await request('/api/auth/login','POST',{email:'qa-account-lifecycle@example.test',password:'QA-local-2026!'})).data;
check('Downgraded role enforced on existing API key',await request(`/api/devices/${a.id}`,'PUT',{location:'QA denied'},accountKey.key),r=>r.status===403,'403');
check('Password update revokes prior sessions',await request('/api/auth/password','PUT',{currentPassword:'QA-local-2026!',newPassword:'QA-local-new-2026!'},refreshed.token),r=>r.status===200,'200');
check('Previous JWT rejected after password update',await request('/api/auth/me','GET',undefined,refreshed.token),r=>r.status===401,'401');
check('Updated password permits login',await request('/api/auth/login','POST',{email:'qa-account-lifecycle@example.test',password:'QA-local-new-2026!'}),r=>r.status===200,'200');
check('Bodyless API key deletion works',await request(`/api/api-keys/${accountKey.id}`,'DELETE',undefined,(await request('/api/auth/login','POST',{email:'qa-account-lifecycle@example.test',password:'QA-local-new-2026!'})).data.token),r=>r.status===200,'200');
check('Deleted API key cannot authenticate',await request('/api/devices','GET',undefined,accountKey.key),r=>r.status===401,'401');
const expired=(await request('/api/api-keys','POST',{name:'QA Expired',expiresAt:new Date(Date.now()-10000).toISOString()},admin)).data;
check('Expired API key rejected',await request('/api/devices','GET',undefined,expired.key),r=>r.status===401,'401');
check('API key lists never include the raw key or hash',await request('/api/api-keys','GET',undefined,admin),r=>r.status===200&&!JSON.stringify(r.data).includes('keyHash')&&!JSON.stringify(r.data).includes(expired.key),'prefix metadata only');
const invalidRequests=[['/api/devices/not-a-uuid','GET'],['/api/metrics?deviceId='+a.id+'&bucket=not-a-bucket','GET'],['/api/metrics?deviceId='+a.id+'&from='+encodeURIComponent(new Date().toISOString())+'&to=2020-01-01T00:00:00Z','GET'],['/api/incidents?limit=0','GET']];
for (const [path,method] of invalidRequests) check('Invalid input is a client error: '+path,await request(path,method,undefined,admin),r=>r.status===400,'400');
await writeFile(out+'/state.json',JSON.stringify({admin,viewer,operator,groupViewer,a,b,live,group,incidentA,incidentB,provider,okChannel,badChannel,dashboardId:dashboards.data.id},null,2),{mode:0o600});
await writeFile(out+'/api-results.json',JSON.stringify({generatedAt:new Date().toISOString(),passed:results.filter(x=>x.passed).length,failed:results.filter(x=>!x.passed).length,aiCalls,webhookCalls,results},null,2));
await db.end(); await new Promise(resolve=>mock.close(resolve));
console.log(JSON.stringify({passed:results.filter(x=>x.passed).length,failed:results.filter(x=>!x.passed).length}));

process.exitCode = results.some(result => !result.passed) ? 1 : 0;
