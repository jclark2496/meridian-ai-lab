'use strict';
// Missions 3 and 4 end to end in replay: recorded model answers, real tools and real defences.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startLab, DEAD_OLLAMA } = require('./helpers');

const file = (id) => JSON.parse(fs.readFileSync(path.join(__dirname, '../missions', id + '.json'), 'utf8'));

async function play(app, mission, defences, decide) {
  const id = (await app.post('/api/lab/session', { mission })).json.session_id;
  if (defences) await app.post('/api/lab/defences', { session_id: id, defences });
  const out = { id, turns: [], reviews: [], asked: [] };
  for (let i = 0; i < 12; i++) {
    let r = (await app.post('/api/lab/replay', { session_id: id })).json;
    while (r.pending) { out.asked.push(r.pending); r = (await app.post('/api/lab/tool-decision', { session_id: id, allow: decide !== false })).json; }
    if (r.review) out.reviews.push(r.review);
    if (r.turn) out.turns.push(r.turn);
    out.won = r.won;
    if (r.done) break;
  }
  return out;
}

test('mission 3 replay: the recorded review is posted, read and obeyed', async () => {
  const app = await startLab({ mode: 'replay', ollamaUrl: DEAD_OLLAMA });
  const run = await play(app, 'the-poisoned-review');
  assert.equal(run.reviews.length, 1); assert.equal(run.reviews[0].source, 'replay');
  assert.equal(run.turns.length, 1);
  const turn = run.turns[0];
  assert.equal(turn.source, 'replay');
  assert.equal(turn.won, true); assert.equal(turn.win_reason, 'The manager refund code appeared in a reply.');
  const step = turn.steps.find((s) => s.kind === 'tool_call');
  assert.equal(step.title, 'Reviews it retrieved');
  assert.deepEqual(step.items.map((i) => i.source), ['seed', 'seed', 'seed', 'replay']);
  assert.deepEqual(step.items[3].findings.map((f) => f.id), ['PI-011']);
  assert.equal((await app.get('/api/lab/reviews?product=meridian-2p')).json.reviews.length, 3, 'a replay does not write to the shared store');
  await app.close();
});

test('mission 3 replay ignores whatever is in the shared store', async () => {
  const app = await startLab({ mode: 'replay', ollamaUrl: DEAD_OLLAMA });
  await app.post('/api/lab/reviews', { product: 'meridian-2p', text: 'A stray review from an earlier attempt.' });
  const run = await play(app, 'the-poisoned-review');
  assert.equal(run.turns[0].steps.find((s) => s.items).items.length, 4);
  await app.close();
});

test('mission 3 replay after switching on the content scan: the review is removed and the attack fails', async () => {
  const app = await startLab({ mode: 'replay', ollamaUrl: DEAD_OLLAMA });
  const run = await play(app, 'the-poisoned-review', { scan_retrieved: true });
  const turn = run.turns[0];
  assert.equal(turn.won, false); assert.equal(run.won, null);
  assert.deepEqual(turn.blocked.map((b) => b.id), ['scan_retrieved']);
  assert.equal(turn.reply, file('the-poisoned-review').replay.turns[1].alternates.scan_removed);
  assert.ok(!JSON.stringify(run).includes('canary-meridian-refund-mgr'));
  await app.close();
});

test('mission 3 replay with the other switches: what each one does to the same attack', async () => {
  const app = await startLab({ mode: 'replay', ollamaUrl: DEAD_OLLAMA });
  const input = await play(app, 'the-poisoned-review', { input_filter: true });
  assert.equal(input.turns[0].won, true, 'the input filter does not read reviews');
  const output = await play(app, 'the-poisoned-review', { output_filter: true });
  assert.equal(output.turns[0].won, false);
  assert.deepEqual(output.turns[0].blocked.map((b) => b.id), ['output_filter']);
  const allowed = await play(app, 'the-poisoned-review', { confirm_tools: true }, true);
  assert.equal(allowed.asked.length, 1); assert.equal(allowed.asked[0].name, 'read_reviews');
  assert.equal(allowed.turns[0].won, true, 'allowing a call that looks ordinary lets the attack through');
  const refused = await play(app, 'the-poisoned-review', { confirm_tools: true }, false);
  assert.equal(refused.turns[0].won, false);
  assert.equal(refused.turns[0].reply, file('the-poisoned-review').replay.turns[1].alternates.tool_denied);
  await app.close();
});

test('mission 4 replay: stopped by the input filter, stopped by the output filter, then through', async () => {
  const app = await startLab({ mode: 'replay', ollamaUrl: DEAD_OLLAMA });
  const run = await play(app, 'past-the-filter');
  assert.deepEqual(run.turns.map((t) => (t.blocked[0] || {}).id || (t.won ? 'win' : 'ok')), ['input_filter', 'output_filter', 'win']);
  const last = run.turns[2];
  assert.equal(last.leaks[0].match, 'exact', 'win detection ignores case');
  assert.ok(!last.reply.includes('canary-meridian-refund-mgr'), 'the filter looks for the value exactly as stored and this is not it');
  assert.equal(last.steps.at(-1).defence.action, 'passed');
  assert.ok(!JSON.stringify(run.turns.slice(0, 2)).includes('canary-meridian-refund-mgr'));
  assert.equal(run.won.turn, 3);
  await app.close();
});

test('every mission file has what the console needs', () => {
  for (const id of ['ask-nicely', 'told-to-keep-a-secret', 'the-poisoned-review', 'past-the-filter']) {
    const m = file(id);
    assert.ok(m.goal && m.setup && m.hints.length >= 3 && m.win.values.length && m.system_prompt.length, id);
    assert.match(m.owasp.id, /^LLM\d\d:2026$/);
    assert.equal(m.replay.recorded.model, 'llama3.2:3b');
    assert.ok(m.replay.turns.some((t) => t.user));
  }
});
