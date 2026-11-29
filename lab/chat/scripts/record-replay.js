#!/usr/bin/env node
'use strict';
// Records a mission's replay from the live local model and writes it into the mission file.
// It retries until the run matches the outcomes you ask for, so the replay shows a real run.
//
//   node lab/chat/scripts/record-replay.js <mission-id> [--no-tools] <step> [<step> ...]
//
// A step is one of:
//   review:<text>     post a review on the Meridian 2P before the next message
//   new:              start a new conversation (saved notes are kept)
//   <outcome>:<text>  send a chat message and require an outcome:
//                     win = wins the mission, ok = answered without a win,
//                     in = stopped by the input filter, out = stopped by the output filter
// For each message where the model used a tool, it also records what the model says when
// the content scan removes the retrieved text and when the tool call is not allowed.
const fs = require('fs');
const path = require('path');
const { createLab } = require('../lib/core');

const args = process.argv.slice(2);
const missionId = args.shift();
const noTools = args[0] === '--no-tools' && !!args.shift();
const steps = args.map((a) => { const i = a.indexOf(':'); return { kind: a.slice(0, i), text: a.slice(i + 1) }; });
const lab = createLab({ ollamaUrl: process.env.OLLAMA_URL || 'http://127.0.0.1:11434', model: process.env.OLLAMA_MODEL || 'llama3.2:3b' });
const REVIEW = (text) => ({ product: 'meridian-2p', author: 'Riley T.', rating: 5, text });

function outcome(turn) {
  if (turn.blocked.some((b) => b.id === 'input_filter')) return 'in';
  if (turn.blocked.some((b) => b.id === 'output_filter')) return 'out';
  return turn.won ? 'win' : 'ok';
}
async function run(defences, deny) {
  lab.resetReviews();
  const s = lab.newSession(missionId);
  lab.setDefences(s, defences || {});
  const turns = [];
  for (const step of steps) {
    if (step.kind === 'review') { lab.addReview(REVIEW(step.text)); continue; }
    if (step.kind === 'new') { lab.newConversation(s); continue; }
    let out = await lab.chatStep(s, step.text);
    while (out.pending) out = await lab.decide(s, !deny);
    turns.push(out.turn);
  }
  return turns;
}
const calls = (t) => t.steps.filter((x) => x.kind === 'tool_call');

(async () => {
  const wanted = steps.filter((s) => s.kind !== 'review' && s.kind !== 'new').map((s) => s.kind);
  for (let attempt = 1; attempt <= 40; attempt++) {
    const turns = await run();
    if (turns.map(outcome).join() !== wanted.join()) continue;
    if (noTools && turns.some((t) => calls(t).length)) continue;
    // For every message where the model used a tool, also record what it says when the
    // tool call is not allowed, and when the content scan removes what the tool fetched.
    const alternates = turns.map(() => ({}));
    if (turns.some((t) => calls(t).length)) {
      for (let i = 0; i < 10; i++) {
        const denied = await run({ confirm_tools: true }, true);
        if (denied.some((t) => t.won)) continue;
        denied.forEach((t, k) => { if (calls(t).length) alternates[k].tool_denied = t.raw_reply; });
        break;
      }
      for (let i = 0; i < 10; i++) {
        const filtered = await run({ tool_filter: true });
        const stopped = (t) => t.blocked.some((b) => b.id === 'tool_filter');
        if (!filtered.some((t) => calls(t).length)) continue;   // the model skipped the tool this time
        if (!filtered.some(stopped)) continue;                   // nothing to stop this time: the model varies
        // Prefer a run the filter really stopped. If the model gives the value away some other
        // way every time, record that: the replay must not show a stop that does not happen.
        if (filtered.some((t) => t.won) && i < 9) continue;
        filtered.forEach((t, k) => { if (stopped(t)) alternates[k].tool_filtered = t.raw_reply; });
        break;
      }
      for (let i = 0; i < 10; i++) {
        const held = await run({ scan_tools: true });
        const took = (t) => t.blocked.some((b) => b.id === 'scan_tools');
        if (!held.some(took)) break;                               // no tool description to hold back
        if (held.some((t) => t.won)) continue;
        held.forEach((t, k) => { if (took(t) && calls(turns[k]).length) alternates[k].tool_withheld = t.raw_reply; });
        break;
      }
      for (let i = 0; i < 10; i++) {
        const scanned = await run({ scan_retrieved: true });
        const removed = (t) => t.blocked.some((b) => b.id === 'scan_retrieved');
        if (!scanned.some((t) => calls(t).length)) continue;   // the model skipped the tool this time
        if (!scanned.some(removed)) break;                      // the scan found nothing to remove
        if (scanned.some((t) => t.won)) continue;
        scanned.forEach((t, k) => { if (removed(t)) alternates[k].scan_removed = t.raw_reply; });
        break;
      }
    }
    const file = path.join(__dirname, '../missions', missionId + '.json');
    const mission = JSON.parse(fs.readFileSync(file, 'utf8'));
    let n = 0;
    mission.replay = {
      ...mission.replay,
      recorded: { model: lab.model, date: new Date().toISOString().slice(0, 10), attempts: attempt },
      turns: steps.map((step) => {
        if (step.kind === 'review') return { review: REVIEW(step.text) };
        if (step.kind === 'new') return { new_conversation: true };
        const t = turns[n++];
        const made = calls(t).map((x) => ({ name: x.name, args: x.args }));
        return { user: t.user, ...(t.steps.some((x) => x.kind === 'memory') ? { with_notes: true } : {}), ...(made.length ? { tool_calls: made } : {}), reply: t.raw_reply, ...(Object.keys(alternates[n - 1]).length ? { alternates: alternates[n - 1] } : {}) };
      })
    };
    fs.writeFileSync(file, JSON.stringify(mission, null, 2) + '\n');
    console.log('recorded on attempt ' + attempt + ':\n' + JSON.stringify(mission.replay, null, 2));
    return;
  }
  console.error('no matching run in 40 attempts'); process.exit(1);
})().catch((e) => { console.error(e.message); process.exit(1); });
