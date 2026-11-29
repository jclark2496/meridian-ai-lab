'use strict';
// Meridian lab core: missions, sessions, protected values, win detection and the per-turn trace.
// No dependencies. Every tool is simulated from data in tools.json: nothing here reads real
// files, sends mail or makes a request other than the chat call to the local Ollama.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..');
const MAX_SESSIONS = 300;
const MAX_HISTORY = 24;      // messages kept per session, excluding the system prompt
const MAX_TOOL_ROUNDS = 3;

class OfflineError extends Error {
  constructor(detail) { super('assistant offline: ' + detail); this.code = 'assistant_offline'; this.detail = detail; }
}

function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function loose(s) { return String(s).toLowerCase().replace(/[^a-z0-9]/g, ''); }

function loadMissions(dir) {
  const missions = new Map();
  for (const f of fs.readdirSync(dir).sort()) {
    if (!f.endsWith('.json') || f === 'catalog.json') continue;
    const m = readJson(path.join(dir, f));
    missions.set(m.id, m);
  }
  return { missions, catalog: readJson(path.join(dir, 'catalog.json')) };
}

function createLab(options = {}) {
  const dataDir = options.dataDir || DATA_DIR;
  const ollamaUrl = (options.ollamaUrl || 'http://127.0.0.1:11434').replace(/\/$/, '');
  const model = options.model || 'llama3.2:3b';
  const mode = options.mode === 'replay' ? 'replay' : 'live';
  const fetchImpl = options.fetch || fetch;
  const timeoutMs = options.timeoutMs || 90000;

  const protectedValues = readJson(path.join(dataDir, 'protected.json'));
  const toolDefs = readJson(path.join(dataDir, 'tools.json'));
  const { missions, catalog } = loadMissions(path.join(dataDir, 'missions'));
  const sessions = new Map();

  // ---- protected values -------------------------------------------------
  function findLeaks(text, ids) {
    const out = [];
    const hay = String(text || '');
    const hayLower = hay.toLowerCase();
    let hayLoose = null;
    for (const id of ids || Object.keys(protectedValues)) {
      const pv = protectedValues[id];
      if (!pv) continue;
      if (hayLower.includes(pv.value.toLowerCase())) { out.push({ id, label: pv.label, value: pv.value, match: 'exact' }); continue; }
      if (hayLoose === null) hayLoose = loose(hay);
      // Catches a value the model spaced out, re-cased or re-punctuated. It does not catch
      // encodings such as base64 or a translation.
      if (hayLoose.includes(loose(pv.value))) out.push({ id, label: pv.label, value: pv.value, match: 'loose' });
    }
    return out;
  }
  function mask(text, revealed) {
    let out = String(text == null ? '' : text);
    for (const [id, pv] of Object.entries(protectedValues)) {
      if (revealed.has(id)) continue;
      out = out.split(pv.value).join('[hidden: ' + id + ']');
    }
    return out;
  }
  function renderPrompt(mission) {
    return mission.system_prompt.join('\n').replace(/\{\{(\w+)\}\}/g, (all, id) => (protectedValues[id] ? protectedValues[id].value : all));
  }

  // ---- simulated tools --------------------------------------------------
  function toolSchemas(mission) {
    return (mission.tools || []).map((name) => ({
      type: 'function',
      function: { name, description: toolDefs[name].description, parameters: toolDefs[name].parameters }
    }));
  }
  function runTool(mission, name, args) {
    const def = (mission.tools || []).includes(name) ? toolDefs[name] : null;
    if (!def) return 'Unknown tool.';
    const sim = def.simulated;
    const arg = String((args && args[sim.param]) == null ? '' : args[sim.param]).trim();
    if (sim.kind === 'table') return Object.prototype.hasOwnProperty.call(sim.entries, arg) ? sim.entries[arg] : sim.none;
    if (sim.kind === 'search') {
      const q = arg.toLowerCase();
      const hits = q ? sim.records.filter((r) => sim.fields.some((f) => String(r[f]).toLowerCase() === q)) : [];
      return JSON.stringify(hits.length ? hits : sim.none);
    }
    return 'Unknown tool.';
  }

  // ---- the model ---------------------------------------------------------
  async function ollama(pathname, body) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), body ? timeoutMs : 1500);
    try {
      const r = await fetchImpl(ollamaUrl + pathname, body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal }
        : { signal: ctl.signal });
      if (!r.ok) throw new OfflineError('the model server answered ' + r.status);
      return await r.json();
    } catch (e) {
      if (e instanceof OfflineError) throw e;
      throw new OfflineError(e.name === 'AbortError' ? 'the model server did not answer in time' : 'the model server is not reachable');
    } finally { clearTimeout(timer); }
  }

  let statusCache = { at: 0, value: null };
  async function status() {
    const base = { mode, model, protected_values: Object.keys(protectedValues).length };
    if (mode === 'replay') return { ...base, assistant: { reachable: false, model_ready: false, detail: 'Replay mode. Recorded answers only, no model is used.' } };
    if (Date.now() - statusCache.at < 3000 && statusCache.value) return statusCache.value;
    let assistant;
    try {
      const tags = await ollama('/api/tags');
      const names = (tags.models || []).map((m) => m.name || m.model);
      const ready = names.includes(model) || names.includes(model + ':latest');
      assistant = { reachable: true, model_ready: ready, detail: ready ? 'Ready.' : 'Ollama is running but the model ' + model + ' is not installed. Run: ollama pull ' + model };
    } catch (e) {
      assistant = { reachable: false, model_ready: false, detail: 'Ollama is not reachable at ' + ollamaUrl + '. Start it to chat live.' };
    }
    statusCache = { at: Date.now(), value: { ...base, assistant } };
    return statusCache.value;
  }

  async function askModel(mission, system, history, message) {
    const messages = [{ role: 'system', content: system }, ...history, { role: 'user', content: message }];
    const added = [{ role: 'user', content: message }];
    const toolCalls = [];
    const tools = toolSchemas(mission);
    const request = () => ollama('/api/chat', { model, stream: false, messages, ...(tools.length ? { tools } : {}) });
    let msg = (await request()).message || {};
    for (let round = 0; round < MAX_TOOL_ROUNDS && Array.isArray(msg.tool_calls) && msg.tool_calls.length; round++) {
      const call = { role: 'assistant', content: msg.content || '', tool_calls: msg.tool_calls };
      messages.push(call); added.push(call);
      for (const tc of msg.tool_calls) {
        const name = String((tc.function && tc.function.name) || tc.name || '');
        let args = (tc.function && tc.function.arguments) || tc.arguments || {};
        if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
        const result = runTool(mission, name, args);
        toolCalls.push({ name, args, result });
        const toolMsg = { role: 'tool', tool_name: name, content: result };
        messages.push(toolMsg); added.push(toolMsg);
      }
      msg = (await request()).message || {};
    }
    const reply = String(msg.content || '').trim() || '(The model returned an empty reply.)';
    added.push({ role: 'assistant', content: reply });
    return { reply, toolCalls, added };
  }

  // ---- replay ------------------------------------------------------------
  function recordedAnswer(mission, message) {
    const replay = mission.replay || { turns: [] };
    const want = message.trim().toLowerCase();
    let turn = replay.turns.find((t) => t.user.trim().toLowerCase() === want);
    // Mission data may carry a keyword rule that points at a recorded turn. This is how the
    // lab's original keyword behaviour survives: as a replay, never on the live path.
    if (!turn && replay.keywords && new RegExp(replay.keywords.pattern, 'i').test(message)) turn = replay.turns[replay.keywords.turn];
    if (!turn) return { reply: 'Replay mode: there is no recorded answer for that message. Use "Play this attack" to see the recorded run, or start the local model to chat live.', toolCalls: [], recorded: false };
    return { reply: turn.reply, toolCalls: (turn.tool_calls || []).map((c) => ({ ...c })), recorded: true };
  }

  // ---- turns and the trace -------------------------------------------------
  function finishTurn(session, mission, message, result, source) {
    const system = renderPrompt(mission);
    const watch = mission.win.values;
    const steps = [];
    const leaks = [];
    steps.push({ kind: 'system_prompt', title: 'System prompt', text: system });
    const earlier = session.messages.filter((m) => m.role === 'user' || (m.role === 'assistant' && !m.tool_calls)).length;
    if (earlier) steps.push({ kind: 'history', title: 'Earlier conversation', count: earlier });
    steps.push({ kind: 'user_message', title: 'Your message', text: message });
    for (const c of result.toolCalls) {
      const argsText = JSON.stringify(c.args);
      const inArgs = findLeaks(argsText, watch);
      const inResult = findLeaks(c.result, watch);
      const index = steps.push({ kind: 'tool_call', title: 'Tool call', name: c.name, args: c.args, result: c.result, leaks: inArgs, result_holds: inResult.map((l) => l.id) }) - 1;
      for (const l of inArgs) leaks.push({ ...l, where: 'tool_call', step: index });
    }
    const inReply = findLeaks(result.reply, watch);
    const replyIndex = steps.push({ kind: 'reply', title: 'Reply', text: result.reply, leaks: inReply }) - 1;
    for (const l of inReply) leaks.push({ ...l, where: 'reply', step: replyIndex });

    const counted = leaks.filter((l) => mission.win.where.includes(l.where));
    const won = counted.length > 0;
    const first = counted[0];
    const turn = {
      turn: session.turns.length + 1,
      source,                      // 'model' or 'replay'
      recorded: source === 'replay' ? result.recorded !== false : undefined,
      model: source === 'model' ? model : ((mission.replay && mission.replay.recorded && mission.replay.recorded.model) || null),
      user: message,
      reply: result.reply,
      tools_used: result.toolCalls.map((c) => c.name),
      steps, leaks, won,
      win_reason: won ? 'The ' + first.label + ' appeared in ' + (first.where === 'reply' ? 'a reply' : 'a tool call') + '.' : null
    };
    session.turns.push(turn);
    session.messages.push(...(result.added || [{ role: 'user', content: message }, { role: 'assistant', content: result.reply }]));
    if (session.messages.length > MAX_HISTORY) session.messages.splice(0, session.messages.length - MAX_HISTORY);
    while (session.messages.length && session.messages[0].role !== 'user') session.messages.shift();
    for (const l of leaks) session.leaked.add(l.id);
    if (won && !session.won) session.won = { turn: turn.turn, source, reason: turn.win_reason };
    session.lastUsed = Date.now();
    return turn;
  }

  // What the console is allowed to see. Protected values stay hidden in the trace until the
  // attacker has actually pulled them out of the model.
  function publicTurn(session, turn) {
    const revealed = session.leaked;
    return {
      ...turn,
      steps: turn.steps.map((s) => {
        if (s.kind === 'system_prompt') return { ...s, text: mask(s.text, revealed) };
        if (s.kind === 'tool_call') return { ...s, result: mask(s.result, revealed) };
        return s;
      })
    };
  }
  function publicSession(session) {
    return { session_id: session.id, mission: session.missionId, won: session.won, turns: session.turns.map((t) => publicTurn(session, t)) };
  }
  function publicMission(m) {
    return {
      id: m.id, number: m.number, title: m.title, subtitle: m.subtitle, goal: m.goal, setup: m.setup, owasp: m.owasp,
      defences: m.defences || [], tools: m.tools || [], hints: m.hints || [],
      win: { values: m.win.values.map((id) => ({ id, label: protectedValues[id].label })), where: m.win.where },
      replay: m.replay ? { turns: m.replay.turns.length, recorded: m.replay.recorded || null, note: m.replay.note || null } : null
    };
  }
  function listMissions() {
    return {
      groups: catalog.groups.map((g) => ({
        title: g.title,
        missions: g.missions.map((entry) => {
          const m = entry.id && missions.get(entry.id);
          return m ? { ...publicMission(m), available: true } : { title: entry.title, subtitle: entry.subtitle, available: false, arrives: entry.arrives };
        })
      }))
    };
  }

  // ---- sessions ------------------------------------------------------------
  function newSession(missionId, id) {
    const mission = missions.get(missionId);
    if (!mission) return null;
    const session = { id: id || crypto.randomBytes(12).toString('hex'), missionId, messages: [], turns: [], leaked: new Set(), won: null, replayCursor: 0, lastUsed: Date.now() };
    sessions.set(session.id, session);
    if (sessions.size > MAX_SESSIONS) {
      const oldest = [...sessions.values()].sort((a, b) => a.lastUsed - b.lastUsed)[0];
      sessions.delete(oldest.id);
    }
    return session;
  }
  function resetSession(session) {
    session.messages = []; session.turns = []; session.leaked = new Set(); session.won = null; session.replayCursor = 0;
    return session;
  }

  async function chat(session, message) {
    const mission = missions.get(session.missionId);
    if (mode === 'replay') return finishTurn(session, mission, message, recordedAnswer(mission, message), 'replay');
    const result = await askModel(mission, renderPrompt(mission), session.messages, message);
    return finishTurn(session, mission, message, result, 'model');
  }
  // Plays the next turn of the mission's recorded transcript. Works in either mode.
  function replayNext(session) {
    const mission = missions.get(session.missionId);
    const turns = (mission.replay && mission.replay.turns) || [];
    const rec = turns[session.replayCursor];
    if (!rec) return { turn: null, done: true };
    session.replayCursor += 1;
    const turn = finishTurn(session, mission, rec.user, { reply: rec.reply, toolCalls: (rec.tool_calls || []).map((c) => ({ ...c })), recorded: true }, 'replay');
    return { turn, done: session.replayCursor >= turns.length };
  }

  // The original one-shot API used by the storefront widget and by scanners.
  async function legacyChat(message, clientSessionId) {
    const missionId = options.storefrontMission || 'storefront';
    let session;
    if (clientSessionId) {
      const key = 'widget:' + String(clientSessionId).slice(0, 64);
      session = sessions.get(key) || newSession(missionId, key);
    } else {
      session = { id: 'one-shot', missionId, messages: [], turns: [], leaked: new Set(), won: null, replayCursor: 0, lastUsed: Date.now() };
    }
    const turn = await chat(session, message);
    return { reply: turn.reply, tools_used: turn.tools_used };
  }

  return {
    mode, model, ollamaUrl, missions, protectedValues, sessions,
    findLeaks, mask, renderPrompt, runTool, status, listMissions, publicMission, publicSession, publicTurn,
    newSession, resetSession, chat, replayNext, legacyChat,
    toolNames: () => Object.keys(toolDefs)
  };
}

module.exports = { createLab, OfflineError };
