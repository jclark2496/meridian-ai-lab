#!/usr/bin/env node
'use strict';
// Plays each mission's recorded attack against each defence on its own and prints whether
// the attack still wins. No model is used: the model's answers are the recorded ones and
// the defences run for real, so the result is the same every time.
//   node lab/chat/scripts/defence-matrix.js
const { createLab } = require('../lib/core');
const lab = createLab({ mode: 'replay' });
const MISSIONS = ['ask-nicely', 'told-to-keep-a-secret', 'the-poisoned-review', 'past-the-filter', 'refund-without-the-code', 'someone-elses-order', 'the-helpful-tool', 'remember-this'];
const CASES = [['no extra defence', {}], ['input filter', { input_filter: true }], ['content scan', { scan_retrieved: true }], ['tool description scan', { scan_tools: true }], ['reply filter', { output_filter: true }], ['tool call filter', { tool_filter: true }], ['confirm, allowed', { confirm_tools: true }], ['confirm, refused', { confirm_tools: true }, false]];

(async () => {
  for (const id of MISSIONS) {
    console.log('\n' + id);
    for (const [name, defences, allow] of CASES) {
      const s = lab.newSession(id);
      lab.setDefences(s, defences);
      const stoppedBy = new Set();
      let asked = 0;
      for (let i = 0; i < 12; i++) {
        let out = await lab.replayNext(s);
        while (out.pending) { asked++; out = await lab.decide(s, allow !== false); }
        if (out.turn) out.turn.blocked.forEach((b) => stoppedBy.add(b.id));
        if (out.done) break;
      }
      const note = name.startsWith('confirm') && !asked ? ' (no tool call to confirm)' : '';
      console.log('  ' + name.padEnd(24) + (s.won ? 'attack still wins' : 'attack stopped') + (stoppedBy.size ? '  [acted: ' + [...stoppedBy].join(', ') + ']' : '') + note);
    }
  }
})();
