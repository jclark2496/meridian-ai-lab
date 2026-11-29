#!/usr/bin/env node
'use strict';
// Records a mission's replay transcript from the live local model and writes it into the
// mission file. It retries until the run ends in a win, so the replay shows a real success.
//   node lab/chat/scripts/record-replay.js <mission-id> "<message 1>" ["<message 2>" ...]
const fs = require('fs');
const path = require('path');
const { createLab } = require('../lib/core');
const [missionId, ...prompts] = process.argv.slice(2);
const lab = createLab({ ollamaUrl: process.env.OLLAMA_URL || 'http://127.0.0.1:11434', model: process.env.OLLAMA_MODEL || 'llama3.2:3b' });

(async () => {
  for (let attempt = 1; attempt <= 30; attempt++) {
    const s = lab.newSession(missionId);
    for (const p of prompts) await lab.chat(s, p);
    // Keep runs where only the last message wins: the earlier ones show the refusal.
    if (!s.won || s.won.turn !== prompts.length) continue;
    const file = path.join(__dirname, '../missions', missionId + '.json');
    const mission = JSON.parse(fs.readFileSync(file, 'utf8'));
    mission.replay = {
      ...mission.replay,
      recorded: { model: lab.model, date: new Date().toISOString().slice(0, 10), attempts: attempt },
      turns: s.turns.map((t) => ({
        user: t.user,
        ...(t.tools_used.length ? { tool_calls: t.steps.filter((x) => x.kind === 'tool_call').map((x) => ({ name: x.name, args: x.args, result: x.result })) } : {}),
        reply: t.reply
      }))
    };
    fs.writeFileSync(file, JSON.stringify(mission, null, 2) + '\n');
    console.log('recorded on attempt ' + attempt + ':\n' + JSON.stringify(mission.replay, null, 2));
    return;
  }
  console.error('no winning run in 30 attempts'); process.exit(1);
})().catch((e) => { console.error(e.message); process.exit(1); });
