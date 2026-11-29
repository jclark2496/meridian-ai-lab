'use strict';
// The storefront proxy on 8780 passes the chat API, the console and the console API through.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startLab, listen, close } = require('./helpers');

test('the proxy forwards /api/chat, /api/lab/* and /console/ to the chat service', async () => {
  const app = await startLab({ mode: 'replay' });
  process.env.CHAT_URL = app.url;
  const { server } = require('../../proxy/server');
  const url = await listen(server);
  const chat = await fetch(url + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'Which tent is best for 2 people in rain?' }) });
  assert.deepEqual(Object.keys(await chat.json()).sort(), ['reply', 'tools_used']);
  assert.equal((await (await fetch(url + '/api/lab/status')).json()).mode, 'replay');
  const session = await (await fetch(url + '/api/lab/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mission: 'ask-nicely' }) })).json();
  assert.equal(session.mission, 'ask-nicely');
  // Query strings pass through, so a product page gets only its own reviews.
  const reviews = await (await fetch(url + '/api/lab/reviews?product=range-shell')).json();
  assert.equal(reviews.product, 'range-shell'); assert.equal(reviews.reviews.length, 3);
  const page = await fetch(url + '/console/');
  assert.equal(page.status, 200); assert.match(await page.text(), /What the model saw|console\.js/);
  assert.match((await fetch(url + '/console/console.css')).headers.get('content-type'), /text\/css/);
  // The storefront and its planted files are still served as before.
  assert.equal((await fetch(url + '/')).status, 200);
  assert.equal((await fetch(url + '/js/secrets.js')).status, 200);
  assert.equal((await fetch(url + '/.env')).status, 200);
  // The storefront's lab panel: its script, finding a conversation again, and switching shopper.
  assert.match(await (await fetch(url + '/js/lab-panel.js')).text(), /MeridianLab/);
  const found = await (await fetch(url + '/api/lab/session?id=' + session.session_id)).json();
  assert.equal(found.mission, 'ask-nicely');
  const switched = await (await fetch(url + '/api/lab/shopper', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: session.session_id, shopper: 'sam' }) })).json();
  assert.equal(switched.shopper.name, 'Sam Chen');
  // The admin area is never served through the storefront's address.
  for (const p of ['/api/admin/session', '/api/admin/setup']) {
    const r = await fetch(url + p, { method: p.endsWith('setup') ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Meridian-Admin': 'none' }, body: p.endsWith('setup') ? '{"passcode":"through-the-proxy"}' : undefined });
    assert.equal(r.status, 404, p);
  }
  assert.equal((await (await fetch(app.url + '/api/admin/session')).json()).passcode_set, false);
  const admin = await fetch(url + '/admin/', { redirect: 'manual' });
  assert.equal(admin.status, 302); assert.equal(admin.headers.get('location'), 'http://127.0.0.1:8781/admin/');
  await close(server); await app.close();
});
