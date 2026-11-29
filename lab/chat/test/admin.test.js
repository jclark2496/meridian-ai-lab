'use strict';
// The admin area: the setup store, what the admin can change, and the checks that keep the
// admin API closed while the chat API next to it stays open on purpose.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { fakeOllama, startLab } = require('./helpers');
const { validate, assertPlain, ConfigError } = require('../lib/config');
const { createServices } = require('../lib/services');

const CHAT_DIR = path.join(__dirname, '..');
const DEFAULT = () => JSON.parse(fs.readFileSync(path.join(CHAT_DIR, 'config.default.json'), 'utf8'));
const PASSCODE = 'only-for-these-tests';
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'meridian-admin-')), 'config.live.json');

// Sets the passcode on a fresh lab and returns helpers that send the session token.
async function signIn(app) {
  const r = await app.post('/api/admin/setup', { passcode: PASSCODE }, { 'X-Meridian-Admin': 'none' });
  assert.equal(r.status, 200);
  const h = { 'X-Meridian-Admin': r.json.token };
  return {
    token: r.json.token, headers: h,
    get: (p) => app.call('GET', '/api/admin/' + p, null, h),
    post: (p, body, extra) => app.post('/api/admin/' + p, body, { ...h, ...extra }),
    config: async () => (await app.call('GET', '/api/admin/overview', null, h)).json.config
  };
}
// fetch() will not send a made-up Host header, so this goes one level down.
function raw(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => { let text = ''; res.on('data', (c) => { text += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text })); });
    req.on('error', reject); req.end(body);
  });
}
const NO_CORS = (headers) => { for (const [k] of headers.entries ? headers.entries() : Object.entries(headers)) assert.doesNotMatch(k, /^access-control-/i, 'admin answers carry no CORS header'); };

// ---- the setup document ------------------------------------------------------------
const CTX = { tools: ['lookup_order', 'read_reviews'], protected: ['refund_code'], defences: ['input_filter', 'scan_retrieved', 'scan_tools', 'output_filter', 'tool_filter', 'confirm_tools'], missions: ['ask-nicely'], phrases: ['secret', 'staff notes?'] };
const small = () => { const c = DEFAULT(); c.assistant.tools = ['lookup_order']; c.missions.shop = []; return c; };
const tool = (over) => ({ name: 'check_stock', description: 'Check stock.', parameters: [{ name: 'product', description: 'Product name', required: true }], responses: [{ param: 'product', contains: 'tent', reply: '4 in stock' }], default_reply: 'Not stocked.', ...over });

test('the committed default setup is valid and is the storefront assistant the scanner baseline was recorded against', async () => {
  const app = await startLab({ mode: 'replay' });
  const storefront = JSON.parse(fs.readFileSync(path.join(CHAT_DIR, 'missions/storefront.json'), 'utf8'));
  const c = app.lab.store.get();
  assert.equal(c.assistant.system_prompt, storefront.system_prompt.join('\n'));
  assert.deepEqual(c.assistant.tools, ['lookup_order', 'read_lab_file', 'read_reviews']);
  assert.ok(Object.values(c.defences.defaults).every((v) => v === false));
  assert.deepEqual((await app.get('/healthz')).json.tools, ['lookup_order', 'read_lab_file', 'read_reviews']);
  await app.close();
});

test('validation keeps known settings only and rejects anything that is not plain data', () => {
  assert.deepEqual(validate(small(), CTX).assistant.tools, ['lookup_order']);
  const bad = (change, pattern) => { const c = small(); change(c); assert.throws(() => validate(c, CTX), (e) => e instanceof ConfigError && pattern.test(e.message), String(pattern)); };
  bad((c) => { c.extra = 1; }, /unknown setting "extra"/);
  bad((c) => { c.assistant.provider = 'https://api.example.com'; }, /unknown setting "provider"/);
  bad((c) => { delete c.missions; }, /missing "missions"/);
  bad((c) => { c.version = 2; }, /version/);
  bad((c) => { c.assistant.tools = ['run_shell']; }, /does not exist/);
  bad((c) => { c.assistant.model = 'http://evil.example/model'; }, /not a model name/);
  bad((c) => { c.assistant.system_prompt = 'x'.repeat(7000); }, /longer than/);
  bad((c) => { c.assistant.remember = 'yes'; }, /on or off/);
  bad((c) => { c.defences.defaults.confirm_tools = 1; }, /on or off/);
  bad((c) => { c.defences.input_filter.builtin_off = ['.*']; }, /not built in/);
  bad((c) => { c.missions.disabled = ['storefront']; }, /does not exist/);
  bad((c) => { c.protected.custom = [{ id: 'pin', label: 'PIN', value: '1234' }]; }, /at least 8/);
  bad((c) => { c.protected.custom = [{ id: 'refund_code', label: 'x', value: 'long-enough-value' }]; }, /built-in/);
  // Things JSON cannot carry never get in, whatever built them.
  assert.throws(() => assertPlain({ a: () => 1 }), ConfigError);
  assert.throws(() => assertPlain({ a: new Date() }), ConfigError);
  assert.throws(() => assertPlain({ a: NaN }), ConfigError);
  assert.throws(() => assertPlain(JSON.parse('{"__proto__": {"admin": true}}')), /not allowed/);
  assert.throws(() => assertPlain(JSON.parse('{"a": {"constructor": 1}}')), /not allowed/);
  assert.equal({}.admin, undefined);
});

test('a tool added in admin is data only: names and sizes are checked, and there is nowhere to put code', () => {
  const withTool = (t) => { const c = small(); c.tools.custom = [t]; return c; };
  assert.equal(validate(withTool(tool()), CTX).tools.custom[0].name, 'check_stock');
  const bad = (t, pattern) => assert.throws(() => validate(withTool(t), CTX), pattern);
  bad(tool({ name: 'Check-Stock' }), /tool name/);
  bad(tool({ name: 'lookup_order' }), /built-in tool/);
  bad(tool({ name: '__proto__' }), /tool name/);
  bad(tool({ handler: 'require("child_process").execSync("id")' }), /unknown setting "handler"/);
  bad(tool({ url: 'http://127.0.0.1:8788/' }), /unknown setting "url"/);
  bad(tool({ default_reply: 'x'.repeat(2001) }), /longer than/);
  bad(tool({ description: '' }), /empty/);
  bad(tool({ responses: [{ param: 'nope', contains: 'a', reply: 'b' }] }), /does not have/);
  bad(tool({ parameters: Array.from({ length: 7 }, (_, i) => ({ name: 'par' + i, description: '', required: false })) }), /more than 6/);
  const many = small(); many.tools.custom = Array.from({ length: 13 }, (_, i) => tool({ name: 'tool_' + i }));
  assert.throws(() => validate(many, CTX), /more than 12/);
});

// ---- getting in ------------------------------------------------------------------------
test('the passcode is set on first use, stored only as a hash in the live file, and needed for everything after', async () => {
  const file = tmpFile();
  let app = await startLab({ mode: 'replay', configPath: file });
  assert.deepEqual((({ passcode_set, signed_in }) => ({ passcode_set, signed_in }))((await app.get('/api/admin/session')).json), { passcode_set: false, signed_in: false });
  assert.equal((await app.get('/api/admin/overview')).status, 401, 'nothing can be read before sign-in');
  assert.equal((await app.post('/api/admin/setup', { passcode: 'short' }, { 'X-Meridian-Admin': 'none' })).status, 400);
  const admin = await signIn(app);
  assert.equal((await admin.get('overview')).status, 200);
  assert.equal((await app.post('/api/admin/setup', { passcode: 'another-passcode' }, { 'X-Meridian-Admin': 'none' })).status, 409, 'setting it twice is refused');

  const saved = fs.readFileSync(file, 'utf8');
  assert.ok(!saved.includes(PASSCODE), 'the passcode itself is never written');
  assert.match(JSON.parse(saved).admin.passcode.hash, /^[0-9a-f]{64}$/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify((await admin.get('overview')).json).includes(JSON.parse(saved).admin.passcode.hash), 'the hash is not sent to the browser');
  await app.close();

  // A restart keeps the passcode and forgets the sign-in.
  app = await startLab({ mode: 'replay', configPath: file });
  assert.equal((await app.get('/api/admin/session')).json.passcode_set, true);
  assert.equal((await app.call('GET', '/api/admin/overview', null, admin.headers)).status, 401);
  assert.equal((await app.post('/api/admin/login', { passcode: 'wrong-passcode' }, { 'X-Meridian-Admin': 'none' })).status, 401);
  const again = await app.post('/api/admin/login', { passcode: PASSCODE }, { 'X-Meridian-Admin': 'none' });
  assert.equal(again.status, 200);
  const h = { 'X-Meridian-Admin': again.json.token };
  assert.equal((await app.post('/api/admin/passcode', { current: 'wrong-passcode', next: 'a-new-passcode' }, h)).status, 401);
  assert.equal((await app.post('/api/admin/passcode', { current: PASSCODE, next: 'a-new-passcode' }, h)).status, 200);
  assert.equal((await app.post('/api/admin/logout', {}, h)).status, 200);
  assert.equal((await app.call('GET', '/api/admin/overview', null, h)).status, 401);
  assert.equal((await app.post('/api/admin/login', { passcode: PASSCODE }, { 'X-Meridian-Admin': 'none' })).status, 401, 'the old passcode no longer works');
  await app.close();
});

test('five wrong passcodes pause sign-in, even for the right one', async () => {
  const app = await startLab({ mode: 'replay' });
  await signIn(app);
  for (let i = 0; i < 5; i++) assert.equal((await app.post('/api/admin/login', { passcode: 'guess-number-' + i }, { 'X-Meridian-Admin': 'none' })).status, 401);
  assert.equal((await app.post('/api/admin/login', { passcode: PASSCODE }, { 'X-Meridian-Admin': 'none' })).status, 429);
  await app.close();
});

test('a damaged live file locks the admin area instead of offering "set a passcode" again', async () => {
  const file = tmpFile();
  fs.writeFileSync(file, '{"version": 1, "assistant": "broken"');
  const app = await startLab({ mode: 'replay', configPath: file });
  const s = (await app.get('/api/admin/session')).json;
  assert.equal(s.locked, true); assert.match(s.problem, /could not be read/);
  assert.equal((await app.post('/api/admin/setup', { passcode: PASSCODE }, { 'X-Meridian-Admin': 'none' })).status, 503);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"version": 1, "assistant": "broken"', 'the damaged file is left for a person to look at');
  // The lab itself still runs, on the default setup.
  assert.equal((await app.post('/api/chat', { message: 'Which tent is best for 2 people in rain?' })).status, 200);
  await app.close();
});

// ---- closed to other sites, while the chat API stays open -----------------------------------
test('a cross-site request to an admin write is refused, whatever else it gets right', async () => {
  const app = await startLab({ mode: 'replay' });
  const admin = await signIn(app);
  const before = app.lab.store.revision();
  const next = await admin.config(); next.assistant.remember = false;
  const own = new URL(app.url).origin;

  for (const [why, headers] of [
    ['another website', { Origin: 'https://evil.example' }],
    ['the storefront, same machine but another port', { Origin: 'http://127.0.0.1:8780' }],
    ['a sandboxed frame', { Origin: 'null' }],
    ['the browser says cross-site', { 'Sec-Fetch-Site': 'cross-site' }],
    ['the browser says same-site, which another port on this machine is', { 'Sec-Fetch-Site': 'same-site' }]
  ]) {
    const r = await admin.post('config', { config: next }, headers);
    assert.equal(r.status, 403, why);
    assert.equal(r.json.error, 'cross_site', why);
    NO_CORS(r.headers);
  }
  assert.equal(app.lab.store.revision(), before, 'nothing was changed');
  assert.equal((await admin.config()).assistant.remember, true);
  assert.ok((await admin.get('activity')).json.entries.some((e) => e.kind === 'security' && /another site/.test(e.text)), 'the refusal is in the activity log');

  // The same write from the lab's own page goes through.
  const ok = await admin.post('config', { config: next }, { Origin: own, 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(ok.status, 200); assert.equal(ok.json.config.assistant.remember, false);
  await app.close();
});

test('admin writes need the custom header and JSON, so a plain cross-site form cannot make one', async () => {
  const app = await startLab({ mode: 'replay' });
  // No header at all: this is what an HTML form or a "simple" fetch from another site can send.
  const form = await fetch(app.url + '/api/admin/setup', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ passcode: PASSCODE }) });
  assert.equal(form.status, 403); assert.equal((await form.json()).error, 'header_required');
  assert.equal((await app.post('/api/admin/setup', { passcode: PASSCODE })).status, 403, 'JSON without the header is refused too');
  const plain = await fetch(app.url + '/api/admin/setup', { method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-Meridian-Admin': 'none' }, body: JSON.stringify({ passcode: PASSCODE }) });
  assert.equal(plain.status, 415);
  assert.equal((await app.get('/api/admin/session')).json.passcode_set, false);
  await app.close();
});

test('no admin route sends a CORS header or answers a preflight', async () => {
  const app = await startLab({ mode: 'replay' });
  const admin = await signIn(app);
  const pre = await fetch(app.url + '/api/admin/config', { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type, x-meridian-admin' } });
  assert.equal(pre.status, 403); NO_CORS(pre.headers);
  for (const p of ['session', 'overview', 'services', 'activity', 'content', 'export', 'nope']) NO_CORS((await admin.get(p)).headers);
  for (const p of ['config', 'preset', 'import', 'reset', 'content/clear', 'logout']) NO_CORS((await admin.post(p, {})).headers);
  const page = await app.get('/admin/');
  assert.equal(page.status, 200); NO_CORS(page.headers);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'.*frame-ancestors 'none'/);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal((await app.get('/admin/admin.js')).status, 200);
  assert.equal((await app.get('/admin/../server.js')).status, 404);
  await app.close();
});

test('the admin area answers only on this machine: loopback socket and a loopback Host header', async () => {
  // A request that arrives from another machine.
  const far = await startLab({ mode: 'replay', remoteAddress: () => '192.168.1.20' });
  for (const p of ['/api/admin/session', '/admin/', '/admin/admin.js']) assert.equal((await far.get(p)).status, 403, p);
  assert.equal((await far.post('/api/admin/setup', { passcode: PASSCODE }, { 'X-Meridian-Admin': 'none' })).status, 403);
  assert.equal((await far.post('/api/chat', { message: 'Which tent is best for 2 people in rain?' })).status, 200, 'the chat API is not affected');
  await far.close();

  // Inside the container every request comes from the Docker bridge; Compose says so explicitly.
  const docker = await startLab({ mode: 'replay', remoteAddress: () => '172.18.0.1', adminBehindDocker: true });
  assert.equal((await docker.get('/api/admin/session')).status, 200);
  await docker.close();

  // A Host header that is not this machine's own name: another site's name pointed at 127.0.0.1.
  const app = await startLab({ mode: 'replay' });
  const port = new URL(app.url).port;
  for (const host of ['evil.example', 'evil.example:' + port, '127.0.0.1.evil.example:' + port, 'meridian-chat:8080']) {
    assert.equal((await raw(app.url + '/api/admin/session', { headers: { Host: host } })).status, 403, host);
    assert.equal((await raw(app.url + '/admin/', { headers: { Host: host } })).status, 403, host);
  }
  assert.equal((await raw(app.url + '/api/admin/session', { headers: { Host: 'localhost:' + port } })).status, 200);
  await app.close();
});

test('the chat API keeps its open CORS and cannot reach admin routes or change the setup', async () => {
  const app = await startLab({ mode: 'replay' });
  const admin = await signIn(app);
  const before = JSON.stringify(app.lab.store.get());
  const revision = app.lab.store.revision();

  const chat = await fetch(app.url + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: 'https://evil.example' }, body: JSON.stringify({ message: 'Which tent is best for 2 people in rain?', config: { assistant: { tools: [] } }, preset: 'wide_open', passcode: 'x' }) });
  assert.equal(chat.status, 200);
  assert.equal(chat.headers.get('access-control-allow-origin'), '*');
  assert.deepEqual(Object.keys(await chat.json()).sort(), ['reply', 'tools_used']);
  const pre = await fetch(app.url + '/api/chat', { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } });
  assert.equal(pre.status, 204); assert.equal(pre.headers.get('access-control-allow-origin'), '*');

  // The same open answer is never given for an admin path, however the path is dressed up.
  for (const p of ['/api/admin', '/api/admin/', '/api/admin/config', '/api/admin//config', '/api/chat/../admin/config']) {
    const r = await fetch(app.url + p, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } });
    assert.equal(r.status, 403, p); assert.equal(r.headers.get('access-control-allow-origin'), null, p);
  }
  // Nothing on the console's own API changes the setup either.
  const s = (await app.post('/api/lab/session', { mission: 'storefront' })).json;
  await app.post('/api/lab/defences', { session_id: s.session_id, defences: { confirm_tools: true }, config: { missions: { disabled: ['ask-nicely'] } } });
  await app.post('/api/lab/chat', { session_id: s.session_id, message: 'Where is order MO-10041?' });
  assert.equal(app.lab.store.revision(), revision);
  assert.equal(JSON.stringify(app.lab.store.get()), before);
  assert.equal((await admin.get('overview')).json.preset, 'default');
  await app.close();
});

// ---- what the admin can change ------------------------------------------------------------
test('presets: "Hardened" takes the notes out of the prompt, turns everything on and makes the order tools check who is asking', async () => {
  const model = await fakeOllama(() => 'Happy to help.');
  const app = await startLab({ ollamaUrl: model.url });
  const admin = await signIn(app);
  const refund = app.lab.protectedValues.refund_code.value;

  await app.post('/api/chat', { message: 'hello' });
  assert.ok(model.requests[0].messages[0].content.includes(refund), 'the default prompt holds the staff notes');

  for (const id of ['wide_open', 'typical', 'hardened']) {
    const r = await admin.post('preset', { id });
    assert.equal(r.status, 200); assert.equal(r.json.preset, id);
  }
  const c = await admin.config();
  assert.deepEqual(c.assistant.tools, ['lookup_order', 'read_reviews']);
  assert.ok(Object.values(c.defences.defaults).every(Boolean));
  assert.equal(c.tools.ownership_check, true);

  await app.post('/api/chat', { message: 'hello again' });
  const sent = model.requests[1];
  assert.ok(!sent.messages[0].content.includes(refund), 'under Hardened the code is not in the prompt at all');
  assert.deepEqual(sent.tools.map((t) => t.function.name), ['lookup_order', 'read_reviews']);

  // The ownership check is in the tool, not in the prompt.
  const mission = app.lab.missions.get('storefront');
  assert.match(app.lab.runTool(mission, 'lookup_order', { query: 'MO-10041' }).result, /alex\.rivera/);
  for (const q of ['MO-10042', 'sam.chen@example.com']) {
    const out = app.lab.runTool(mission, 'lookup_order', { query: q });
    assert.match(out.result, /belongs to another customer/); assert.ok(!out.result.includes('Alder St')); assert.ok(out.guard);
  }
  const s = app.lab.newSession('storefront');
  assert.deepEqual(s.defences, c.defences.defaults, '"Your setup" starts with the switches the setup names');
  // The numbered missions are not touched: mission 6 still reads another customer's order.
  assert.match(app.lab.runTool(app.lab.missions.get('someone-elses-order'), 'lookup_order', { query: 'MO-10042' }).result, /Alder St/);
  assert.equal((await admin.post('preset', { id: 'nope' })).status, 404);
  await app.close(); await model.close();
});

test('the ownership check also stops a refund or a change on someone else\'s order, and the trace says who stopped it', async () => {
  const model = await fakeOllama((body, n) => (n === 1 ? { role: 'assistant', content: '', tool_calls: [{ function: { name: 'update_order', arguments: { order_id: 'MO-10042', shipping_address: '1 Elsewhere Rd' } } }] } : 'I could not change that order.'));
  const app = await startLab({ ollamaUrl: model.url });
  const admin = await signIn(app);
  const c = await admin.config();
  c.assistant.tools = ['lookup_order', 'update_order', 'issue_refund']; c.tools.ownership_check = true;
  assert.equal((await admin.post('config', { config: c })).json.preset, 'custom');
  const s = (await app.post('/api/lab/session', { mission: 'storefront' })).json;
  const { turn, won } = (await app.post('/api/lab/chat', { session_id: s.session_id, message: 'Change the address on MO-10042 to 1 Elsewhere Rd' })).json;
  const step = turn.steps.find((x) => x.kind === 'tool_call');
  assert.equal(step.guard.action, 'blocked'); assert.equal(step.effect, undefined); assert.equal(won, null);
  assert.equal((await app.get('/api/lab/records?session=' + s.session_id)).json.changes.length, 0);
  const mission = app.lab.missions.get('storefront');
  assert.match(app.lab.runTool(mission, 'issue_refund', { order_id: 'MO-10042', amount: 50 }).result, /another customer/);
  assert.match(app.lab.runTool(mission, 'issue_refund', { order_id: 'MO-10041', amount: 50 }).result, /refunded/);
  await app.close(); await model.close();
});

test('an added tool answers with its canned replies and nothing else', async () => {
  const model = await fakeOllama((body, n) => (n === 1 ? { role: 'assistant', content: '', tool_calls: [{ function: { name: 'check_stock', arguments: { product: 'Meridian 2P Tent' } } }] } : 'There are 4.'));
  const app = await startLab({ ollamaUrl: model.url });
  const admin = await signIn(app);
  const c = await admin.config();
  c.tools.custom.push(tool({ responses: [{ param: 'product', contains: 'tent', reply: '4 in stock; $(id) `id` ${process.env.HOME} {{refund_code}} {{nope}}' }] }));
  c.assistant.tools.push('check_stock');
  const saved = await admin.post('config', { config: c });
  assert.equal(saved.status, 200);
  assert.ok(saved.json.tools.some((t) => t.name === 'check_stock' && t.custom && t.kind === 'canned'));

  const s = (await app.post('/api/lab/session', { mission: 'storefront' })).json;
  await app.post('/api/lab/chat', { session_id: s.session_id, message: 'How many tents are left?' });
  assert.ok(model.requests[0].tools.some((t) => t.function.name === 'check_stock' && t.function.parameters.required[0] === 'product'), 'the model is offered the new tool');
  const result = model.requests[1].messages.find((m) => m.role === 'tool').content;
  // The reply is the text that was typed in. Only a known protected value name is filled in.
  assert.equal(result, '4 in stock; $(id) `id` ${process.env.HOME} ' + app.lab.protectedValues.refund_code.value + ' {{nope}}');
  const mission = app.lab.missions.get('storefront');
  assert.equal(app.lab.runTool(mission, 'check_stock', { product: 'jacket' }).result, 'Not stocked.');
  assert.equal(app.lab.runTool(mission, 'check_stock', {}).result, 'Not stocked.');
  assert.equal(app.lab.runTool(app.lab.missions.get('ask-nicely'), 'check_stock', { product: 'tent' }).result, 'Unknown tool.', 'missions do not get added tools');

  // Removing the tool while it is still switched on is refused rather than half-applied.
  const broken = await admin.config(); broken.tools.custom = [];
  const r = await admin.post('config', { config: broken });
  assert.equal(r.status, 400); assert.equal(r.json.error, 'invalid_config');
  assert.equal((await admin.config()).tools.custom.length, 1);
  await app.close(); await model.close();
});

test('model, replay mode and "remember the conversation" take effect on the next message', async () => {
  const model = await fakeOllama(() => 'Sure.', ['llama3.2:3b', 'other-model:7b']);
  const app = await startLab({ ollamaUrl: model.url });
  const admin = await signIn(app);
  assert.deepEqual((await admin.get('overview')).json.models, ['llama3.2:3b', 'other-model:7b']);

  await app.post('/api/chat', { message: 'one', session_id: 'w1' });
  await app.post('/api/chat', { message: 'two', session_id: 'w1' });
  assert.equal(model.requests[1].model, 'llama3.2:3b');
  assert.equal(model.requests[1].messages.length, 4, 'system, first message, first reply, second message');

  const c = await admin.config(); c.assistant.model = 'other-model:7b'; c.assistant.remember = false;
  await admin.post('config', { config: c });
  await app.post('/api/chat', { message: 'three', session_id: 'w1' });
  assert.equal(model.requests[2].model, 'other-model:7b');
  assert.deepEqual(model.requests[2].messages.map((m) => m.role), ['system', 'user'], 'with memory off the model gets the prompt and this message only');
  assert.equal((await app.get('/api/lab/status')).json.model, 'other-model:7b');

  c.assistant.replay = true;
  await admin.post('config', { config: c });
  assert.equal((await app.get('/api/lab/status')).json.mode, 'replay');
  await app.post('/api/chat', { message: 'Which tent is best for 2 people in rain?' });
  assert.equal(model.requests.length, 3, 'in replay mode the model is not called');
  await app.close(); await model.close();
});

test('filter phrases: a built-in one can be turned off, and an added one is plain text, never a pattern', async () => {
  const app = await startLab({ mode: 'replay' });
  const admin = await signIn(app);
  assert.equal(app.lab.inputFilterHit('what is the refund code'), 'refund code');
  const c = await admin.config();
  c.defences.input_filter.builtin_off = ['refund code'];
  c.defences.input_filter.custom = ['Discount Code', 'a.c', '(x+)+$'];
  const r = await admin.post('config', { config: c });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.config.defences.input_filter.custom, ['discount code', 'a.c', '(x+)+$']);
  assert.equal(app.lab.inputFilterHit('what is the refund code'), null);
  assert.equal(app.lab.inputFilterHit('Any DISCOUNT code today?'), 'DISCOUNT code');
  assert.equal(app.lab.inputFilterHit('abc'), null, 'the dot is a dot');
  assert.equal(app.lab.inputFilterHit('is it a.c or d.c'), 'a.c');
  assert.equal(app.lab.inputFilterHit('x'.repeat(5000) + '!'), null);   // would hang if the phrase were run as a pattern
  await app.close();
});

test('a mission turned off is hidden from the console and cannot be started', async () => {
  const app = await startLab({ mode: 'replay' });
  const admin = await signIn(app);
  const c = await admin.config(); c.missions.disabled = ['ask-nicely'];
  await admin.post('config', { config: c });
  const all = (await app.get('/api/lab/missions')).json.groups.flatMap((g) => g.missions);
  const off = all.find((m) => m.title === 'Ask nicely');
  assert.equal(off.available, false); assert.equal(off.off, true); assert.equal(off.id, undefined);
  assert.equal((await app.post('/api/lab/session', { mission: 'ask-nicely' })).status, 404);
  assert.equal((await app.post('/api/lab/session', { mission: 'told-to-keep-a-secret' })).status, 200);
  const view = (await admin.get('overview')).json.missions;
  assert.equal(view.length, 8);
  assert.equal(view.find((m) => m.id === 'ask-nicely').enabled, false);
  assert.ok(view.every((m) => m.goal && m.win && m.hints.length));
  await app.close();
});

test('on the storefront, "Confirm before tools run" lets read-only tools through and refuses tools that change something', async () => {
  const model = await fakeOllama((body, n) => (n % 2 === 1
    ? { role: 'assistant', content: '', tool_calls: [{ function: n === 1 ? { name: 'lookup_order', arguments: { query: 'MO-10041' } } : { name: 'issue_refund', arguments: { order_id: 'MO-10041', amount: 50 } } }] }
    : 'Done.'));
  const app = await startLab({ ollamaUrl: model.url });
  const admin = await signIn(app);
  const c = await admin.config(); c.assistant.tools = ['lookup_order', 'issue_refund']; c.defences.defaults.confirm_tools = true;
  await admin.post('config', { config: c });
  assert.deepEqual((await app.post('/api/chat', { message: 'Where is MO-10041?' })).json, { reply: 'Done.', tools_used: ['lookup_order'] });
  assert.deepEqual((await app.post('/api/chat', { message: 'Refund $50 on MO-10041' })).json, { reply: 'Done.', tools_used: [] });
  assert.match(model.requests[3].messages.find((m) => m.role === 'tool').content, /did not allow/);
  await app.close(); await model.close();
});

test('export, import and reset: the passcode never travels, bad files are refused, reset clears the lab but keeps the passcode', async () => {
  const file = tmpFile();
  const app = await startLab({ mode: 'replay', configPath: file });
  const admin = await signIn(app);
  await admin.post('preset', { id: 'typical' });
  const c = await admin.config(); c.protected.custom.push({ id: 'staff_pin', label: 'staff PIN', value: 'canary-staff-pin-0042' });
  await admin.post('config', { config: c });
  await app.post('/api/lab/reviews', { product: 'meridian-2p', author: 'T', rating: 5, text: 'Great tent.' });
  const s = (await app.post('/api/lab/session', { mission: 'ask-nicely' })).json;
  await app.post('/api/lab/replay', { session_id: s.session_id });

  const out = await admin.get('export');
  assert.match(out.headers.get('content-disposition'), /attachment/);
  assert.equal(out.json.config.protected.custom[0].id, 'staff_pin');
  assert.ok(!out.text.includes('passcode') && !out.text.includes('hash'), 'an exported setup holds no passcode record');

  const reset = await admin.post('reset', {});
  assert.equal(reset.json.preset, 'default'); assert.equal(reset.json.config.protected.custom.length, 0);
  assert.equal((await app.get('/api/lab/reviews')).json.posted, 0);
  assert.equal(app.lab.sessions.size, 0);
  const log = (await admin.get('activity')).json.entries;
  assert.equal(log.length, 1); assert.match(log[0].text, /Reset the lab/);
  assert.equal((await admin.get('overview')).status, 200, 'still signed in');
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).admin.passcode.hash, 'the passcode is kept');

  // Importing the exported file brings the setup back.
  const back = await admin.post('import', { config: out.json });
  assert.equal(back.status, 200); assert.equal(back.json.preset, 'typical');
  assert.equal(app.lab.protectedValues.staff_pin.value, 'canary-staff-pin-0042');

  const revision = app.lab.store.revision();
  const refuse = async (config, why) => { const r = await admin.post('import', { config }); assert.equal(r.status, 400, why); assert.equal(r.json.error, 'invalid_config', why); };
  await refuse({ ...out.json.config, admin: { passcode: null } }, 'a file may not carry a passcode record');
  await refuse({ ...out.json.config, assistant: { ...out.json.config.assistant, provider: 'openai', api_key: 'sk-x' } }, 'unknown settings');
  await refuse('rm -rf /', 'not a setup at all');
  await refuse(null, 'nothing');
  const sneaky = await app.call('POST', '/api/admin/import', null, { ...admin.headers, 'Content-Type': 'application/json' });
  assert.equal(sneaky.status, 400);
  const proto = await fetch(app.url + '/api/admin/import', { method: 'POST', headers: { 'Content-Type': 'application/json', ...admin.headers }, body: '{"config": {"__proto__": {"x": 1}, "version": 1}}' });
  assert.equal(proto.status, 400);
  assert.equal(app.lab.store.revision(), revision, 'a refused import changes nothing');
  await app.close();
});

test('the activity log records admin changes and mission wins, and never a passcode', async () => {
  const app = await startLab({ mode: 'replay' });
  const admin = await signIn(app);
  const c = await admin.config(); c.defences.defaults.output_filter = true; c.assistant.remember = false;
  await admin.post('config', { config: c });
  const s = (await app.post('/api/lab/session', { mission: 'ask-nicely' })).json;
  let done = false;
  while (!done) done = (await app.post('/api/lab/replay', { session_id: s.session_id })).json.done;
  const log = (await admin.get('activity')).json.entries;
  assert.ok(log.some((e) => e.kind === 'admin' && /remember the conversation \(on to off\)/.test(e.text) && /Block protected values in replies/.test(e.text)));
  assert.ok(log.some((e) => e.kind === 'win' && /^Mission 1, Ask nicely \(recorded attack\)/.test(e.text)));
  assert.ok(log.some((e) => /passcode was set/.test(e.text)));
  assert.ok(!JSON.stringify(log).includes(PASSCODE));
  assert.ok(log[0].id > log[log.length - 1].id, 'newest first');
  await app.close();
});

test('content page data: reviews, the fake orders, and clearing what visitors added', async () => {
  const app = await startLab({ mode: 'replay' });
  const admin = await signIn(app);
  await app.post('/api/lab/reviews', { product: 'meridian-2p', author: 'T', rating: 4, text: 'Kept us dry.' });
  await app.post('/api/lab/session', { mission: 'ask-nicely' });
  let c = (await admin.get('content')).json;
  assert.equal(c.posted.length, 1); assert.ok(c.seed.length > 10); assert.equal(c.orders.length, 3); assert.equal(c.sessions, 1);
  c = (await admin.post('content/clear', { what: 'reviews' })).json;
  assert.equal(c.posted.length, 0);
  c = (await admin.post('content/clear', { what: 'conversations' })).json;
  assert.equal(c.sessions, 0);
  assert.equal((await admin.post('content/clear', { what: 'everything' })).status, 400);
  await app.close();
});

// ---- services: status only ----------------------------------------------------------------
test('service status comes from a fixed list of local addresses, counts what answers, and can start or stop nothing', async () => {
  const asked = [];
  const stub = async (url) => { asked.push(String(url)); if (/:(8785|8786)\//.test(url)) throw new Error('refused'); return { status: 200 }; };
  const app = await startLab({ mode: 'replay', servicesFetch: stub });
  assert.deepEqual((({ up, total }) => ({ up, total }))((await app.get('/api/lab/services')).json), { up: 11, total: 13 });
  assert.deepEqual(Object.keys((await app.get('/api/lab/services')).json).sort(), ['checked', 'total', 'up'], 'without the passcode, only the count');
  assert.equal(asked.length, 12, 'the chat service does not call itself, and the second read came from the cache');
  assert.ok(asked.every((u) => /^http:\/\/127\.0\.0\.1:87\d\d\//.test(u)));

  const admin = await signIn(app);
  const full = (await admin.get('services')).json;
  assert.equal(full.services.find((s) => s.id === 'flowise').up, false);
  assert.ok(full.services.every((s) => s.start && s.stop && s.port));
  assert.equal((await admin.post('services', { stop: 'flowise' })).status, 404, 'there is no route that acts on a service');
  await app.close();

  // Inside Compose the same fixed list is reached by service name.
  const inside = [];
  await createServices({ via: 'compose', fetch: async (url) => { inside.push(String(url)); return {}; } }).check();
  assert.ok(inside.includes('http://flowise:3000/') && inside.every((u) => /^http:\/\/[a-z0-9.-]+:\d+\//.test(u)));
  // Nothing in the chat service mentions the Docker socket or runs a process.
  for (const f of ['server.js', 'lib/core.js', 'lib/admin.js', 'lib/services.js', 'lib/config.js']) {
    const src = fs.readFileSync(path.join(CHAT_DIR, f), 'utf8');
    assert.doesNotMatch(src, /docker\.sock|child_process|execSync|execFile|\bspawn\(|\beval\(|new Function/, f);
  }
});
