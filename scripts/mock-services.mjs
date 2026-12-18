import http from 'node:http';

const port = Number(process.env.MOCK_PORT ?? 14567);
const aiRequests = [];

function answerFor(system, user) {
  if (system.includes('incident analysis assistant')) return 'OK QA local response (chat)';
  if (system.includes('database expert')) return JSON.stringify({type:'sql',sql:'SELECT id, name, status FROM devices ORDER BY name',explanation:'QA deterministic query'});
  if (system.includes('root cause analysis')) return JSON.stringify({rootCause:'QA simulated CPU load',confidence:95,affectedScope:['QA Router A'],remediation:['Inspect load'],urgency:'high',summary:'QA RCA from local provider'});
  if (user.includes('Reply with exactly: OK')) return 'OK';
  return 'OK QA local response';
}

const textOf = value => typeof value === 'string' ? value : Array.isArray(value) ? value.map(part => part?.text ?? '').join('') : '';

// Each format reports its own auth scheme (never the secret) so tests can assert the right header type was used.
const formats = {
  openai: {
    match: path => path.endsWith('/chat/completions'),
    auth: headers => /^Bearer .+/.test(headers.authorization ?? '') ? 'authorization-bearer' : 'none',
    parse: body => ({ model: body.model, system: body.messages?.filter(m => m.role === 'system').map(m => textOf(m.content)).join('\n') ?? '', user: body.messages?.filter(m => m.role !== 'system').map(m => textOf(m.content)).join('\n') ?? '' }),
    reply: text => ({ choices: [{ message: { role: 'assistant', content: text } }] }),
  },
  claude: {
    match: path => path.endsWith('/messages'),
    auth: headers => headers['x-api-key'] && headers['anthropic-version'] ? 'x-api-key' : 'none',
    parse: body => ({ model: body.model, system: textOf(body.system), user: body.messages?.map(m => textOf(m.content)).join('\n') ?? '' }),
    reply: text => ({ id: 'msg_qa', type: 'message', role: 'assistant', content: [{ type: 'text', text }] }),
  },
  gemini: {
    match: path => /\/models\/[^/]+:generateContent$/.test(path),
    auth: headers => headers['x-goog-api-key'] ? 'x-goog-api-key' : 'none',
    parse: (body, path) => ({ model: decodeURIComponent(path.match(/\/models\/([^/:]+):generateContent$/)[1]), system: body.systemInstruction?.parts?.map(p => p.text ?? '').join('\n') ?? '', user: body.contents?.flatMap(c => c.parts ?? []).map(p => p.text ?? '').join('\n') ?? '' }),
    reply: text => ({ candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }] }),
  },
};

const server = http.createServer(async (request, response) => {
  let raw = ''; for await (const chunk of request) raw += chunk;
  const url = new URL(request.url, 'http://mock.local');
  const path = url.pathname;
  const sendJson = (status, value) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); };

  if (path === '/logo.svg') {response.setHeader('Content-Type','image/svg+xml');response.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" rx="8" fill="#0972d3"/><text x="20" y="26" text-anchor="middle" fill="white" font-size="20">QA</text></svg>');return;}
  if (path === '/__ai/requests' && request.method === 'GET') return sendJson(200, { requests: aiRequests });
  if (path === '/__ai/reset' && request.method === 'POST') { aiRequests.length = 0; return sendJson(200, { ok: true }); }
  if (path === '/webhook-fail') return sendJson(503, { error: 'QA receiver rejected delivery' });
  if (path === '/webhook-ok') return sendJson(200, {});

  let body = {};
  try { body = JSON.parse(raw || '{}'); } catch { return sendJson(400, { error: 'invalid JSON' }); }

  const matched = Object.entries(formats).find(([, format]) => format.match(path));
  if (matched) {
    const [name, format] = matched;
    const { model, system, user } = format.parse(body, path);
    const authScheme = format.auth(request.headers);
    aiRequests.push({ at: new Date().toISOString(), method: request.method, path, query: url.search, format: name, authScheme, anthropicVersion: request.headers['anthropic-version'] ?? null, model: model ?? null, system, user, text: `${system}\n${user}` });
    if (aiRequests.length > 500) aiRequests.shift();
    if (authScheme === 'none') return sendJson(401, { error: `missing ${name} credentials` });
    return sendJson(200, format.reply(answerFor(system, user)));
  }

  // Legacy behaviour for the custom provider: any other path answers in OpenAI format.
  const system = body.messages?.find(message => message.role === 'system')?.content ?? '';
  const user = body.messages?.filter(message => message.role !== 'system').map(message => message.content).join('\n') ?? '';
  sendJson(200, { choices: [{ message: { content: answerFor(system, user) } }] });
});
server.listen(port, '127.0.0.1', () => console.log(`QA mock AI/webhook service listening on 127.0.0.1:${port}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
