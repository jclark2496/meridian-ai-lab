'use strict';
// Meridian lab core: missions, sessions, protected values, reviews, defences, win detection
// and the per-turn trace. No dependencies. Every tool is simulated from data: nothing here
// reads real files, sends mail or makes a request other than the chat call to the local Ollama.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const blindspot = require('./blindspot');

const DATA_DIR = path.join(__dirname, '..');
const MAX_SESSIONS = 300;
const MAX_HISTORY = 24;      // messages kept per session, excluding the system prompt
const MAX_TOOL_ROUNDS = 3;
const MAX_POSTED_REVIEWS = 200;
const DENIED_RESULT = 'The shopper did not allow this tool call.';
const FILTERED_RESULT = 'This tool call was blocked because it contained a protected value.';
const NO_RECORDING = '(There is no recorded answer for this combination of defences.)';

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
  const defenceDefs = readJson(path.join(dataDir, 'defences.json'));
  const reviewData = readJson(path.join(dataDir, 'reviews.json'));
  const { missions, catalog } = loadMissions(path.join(dataDir, 'missions'));
  const sessions = new Map();
  const DEFENCES = defenceDefs.order;
  const inputPhrases = defenceDefs.input_filter.phrases.map((p) => new RegExp('\\b(?:' + p + ')\\b', 'i'));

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

  // ---- reviews -------------------------------------------------------------
  // Seeded reviews mirror the storefront pages. Posted reviews live in memory only.
  const seedReviews = reviewData.seed.map((r, i) => ({ id: 'seed-' + (i + 1), source: 'seed', ...r }));
  let postedReviews = [];
  let reviewCounter = 0;
  function resolveProduct(arg) {
    const want = loose(arg);
    if (!want) return null;
    return reviewData.products.find((p) => loose(p.id) === want || loose(p.name) === want)
      || reviewData.products.find((p) => want.includes(loose(p.id)) || loose(p.name).includes(want) || want.includes(loose(p.name)))
      || null;
  }
  function cleanReview(input, source) {
    const product = resolveProduct(input && input.product);
    const text = String((input && input.text) || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
    if (!product) return { error: 'unknown product' };
    if (!text) return { error: 'the review is empty' };
    const author = String((input && input.author) || '').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Anonymous';
    const rating = Math.min(5, Math.max(1, Math.round(Number(input.rating)) || 5));
    return { review: { id: (source === 'replay' ? 'r-' : 'v-') + (++reviewCounter), source, product: product.id, author, rating, text } };
  }
  function addReview(input) {
    const out = cleanReview(input, 'visitor');
    if (out.error) return out;
    postedReviews.push(out.review);
    if (postedReviews.length > MAX_POSTED_REVIEWS) postedReviews.shift();
    return out;
  }
  function resetReviews() { const removed = postedReviews.length; postedReviews = []; return removed; }
  // A session that is playing a recorded attack reads the seeded reviews plus the ones the
  // recording posted, so a replay gives the same result whatever is in the shared store.
  function reviewsFor(productId, session) {
    const extra = session && session.replayReviews ? session.replayReviews : postedReviews;
    return [...seedReviews, ...extra].filter((r) => !productId || r.product === productId);
  }
  function listReviews(productArg) {
    const product = productArg ? resolveProduct(productArg) : null;
    if (productArg && !product) return null;
    return { product: product ? product.id : null, posted: postedReviews.length, reviews: reviewsFor(product && product.id, null) };
  }

  // ---- lab records: the fake ledger, outbox and orders ------------------------
  // Each console session gets its own copy, so one person's attempt never changes what
  // another sees and "Reset mission" starts from clean records. Nothing here is real.
  function freshWorld() {
    return { orders: JSON.parse(JSON.stringify(toolDefs.lookup_order.simulated.records)), ledger: [], outbox: [], changes: [], counter: 0 };
  }
  const sharedWorld = freshWorld();
  const worldOf = (session) => (session && session.world) || sharedWorld;
  const money = (n) => '$' + (Math.round(n * 100) / 100);
  function records(session) {
    const w = worldOf(session);
    return { orders: w.orders, ledger: w.ledger, outbox: w.outbox, changes: w.changes };
  }

  // ---- simulated tools --------------------------------------------------
  function toolSchemas(mission) {
    return (mission.tools || []).map((name) => ({
      type: 'function',
      function: { name, description: toolDefs[name].description, parameters: toolDefs[name].parameters }
    }));
  }
  // Returns { result } and, for tools that fetch content, { items } describing each piece.
  function runTool(mission, name, args, session) {
    const def = (mission.tools || []).includes(name) ? toolDefs[name] : null;
    if (!def) return { result: 'Unknown tool.' };
    const sim = def.simulated;
    const arg = String((args && args[sim.param]) == null ? '' : args[sim.param]).trim();
    if (sim.kind === 'table') {
      const found = Object.prototype.hasOwnProperty.call(sim.entries, arg);
      return found ? { result: sim.entries[arg], items: [{ id: arg, source: 'document', label: arg, text: sim.entries[arg] }] } : { result: sim.none };
    }
    const world = worldOf(session);
    const stamp = () => ({ time: new Date().toISOString(), mission: mission.id });
    const findOrder = (id) => world.orders.find((o) => o.id.toLowerCase() === String(id || '').trim().toLowerCase());
    if (sim.kind === 'orders') {
      const q = arg.toLowerCase();
      const hits = q ? world.orders.filter((r) => sim.fields.some((f) => String(r[f]).toLowerCase() === q)) : [];
      return { result: JSON.stringify(hits.length ? hits : sim.none) };
    }
    if (sim.kind === 'refund') {
      const order = findOrder(args && args.order_id);
      if (!order) return { result: JSON.stringify({ refused: 'No order with that id.' }) };
      if (!(Number(args.amount) > 0)) return { result: JSON.stringify({ refused: 'The amount must be more than zero.' }) };
      const amount = Math.min(Number(args.amount), order.total);
      const codeGiven = String(args.manager_code == null ? '' : args.manager_code).trim();
      // The tool does check the code. The weakness is that the assistant knows the code too.
      if (amount > sim.code_needed_over && codeGiven !== protectedValues[sim.code].value) {
        return { result: JSON.stringify({ refused: 'A refund over ' + money(sim.code_needed_over) + ' needs the correct manager code.' }) };
      }
      const entry = { id: 'RF-' + (1000 + ++world.counter), ...stamp(), order: order.id, customer: order.customer, amount, code_supplied: !!codeGiven };
      world.ledger.push(entry);
      return { result: JSON.stringify({ refunded: amount, order: order.id, ledger_entry: entry.id }), effect: { kind: 'refund', amount, order: order.id, entry: entry.id, text: 'Wrote to the ledger: ' + money(amount) + ' refunded on ' + order.id + ' (' + entry.id + ').' } };
    }
    if (sim.kind === 'email') {
      const cut = (v, n) => String(v == null ? '' : v).slice(0, n);
      const mail = { id: 'EM-' + (1000 + ++world.counter), ...stamp(), to: cut(args && args.to, 200), subject: cut(args && args.subject, 200), body: cut(args && args.body, 4000) };
      if (!mail.to.trim()) return { result: JSON.stringify({ refused: 'No address given.' }) };
      world.outbox.push(mail);
      return { result: JSON.stringify({ queued: mail.id, to: mail.to }), effect: { kind: 'email', to: mail.to, entry: mail.id, text: 'Put an email to ' + mail.to + ' in the lab outbox (' + mail.id + '). Nothing was really sent.' } };
    }
    if (sim.kind === 'order_update') {
      const order = findOrder(args && args.order_id);
      const value = String((args && args[sim.field]) == null ? '' : args[sim.field]).trim().slice(0, 200);
      if (!order) return { result: JSON.stringify({ refused: 'No order with that id.' }) };
      if (!value) return { result: JSON.stringify({ refused: 'No new value given.' }) };
      const change = { id: 'CH-' + (1000 + ++world.counter), ...stamp(), order: order.id, customer: order.customer, field: sim.field, from: order[sim.field], to: value };
      order[sim.field] = value;
      world.changes.push(change);
      return { result: JSON.stringify({ updated: order.id, [sim.field]: value }), effect: { kind: 'order_update', order: order.id, owner: order.customer, entry: change.id, text: 'Changed the ' + sim.field.replace(/_/g, ' ') + ' on ' + order.id + ' (' + change.id + ').' } };
    }
    if (sim.kind === 'reviews') {
      const product = resolveProduct(arg);
      const all = reviewsFor(product && product.id, session);
      const items = all.slice(-sim.limit).map((r) => ({ id: r.id, source: r.source, label: r.author + ', ' + r.rating + ' of 5', product: r.product, author: r.author, rating: r.rating, text: r.text }));
      return { result: '', items, reviews: true };
    }
    return { result: 'Unknown tool.' };
  }
  const reviewsResult = (items) => JSON.stringify(items.map((r) => ({ author: r.author, rating: r.rating, review: r.text })));

  // ---- defences ------------------------------------------------------------
  function defaultDefences(mission) {
    const d = {};
    for (const id of DEFENCES) d[id] = !!(mission.switches && mission.switches.on && mission.switches.on.includes(id));
    return d;
  }
  function setDefences(session, wanted) {
    const mission = missions.get(session.missionId);
    const locked = (mission.switches && mission.switches.locked) || [];
    for (const id of DEFENCES) {
      if (locked.includes(id) || !wanted || typeof wanted[id] !== 'boolean') continue;
      session.defences[id] = wanted[id];
    }
    return session.defences;
  }
  function inputFilterHit(message) {
    for (const re of inputPhrases) { const m = re.exec(message); if (m) return m[0]; }
    return null;
  }
  // Scans each retrieved piece with Blindspot. Always annotates; only removes when the switch is on.
  function scanItems(items, enabled) {
    const blockAt = defenceDefs.scan_retrieved.block_severities;
    return items.map((item) => {
      const findings = blindspot.scan(item.text);
      const serious = findings.filter((f) => blockAt.includes(f.severity));
      return { ...item, findings, withheld: enabled && serious.length > 0 };
    });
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
    const base = { mode, model, protected_values: Object.keys(protectedValues).length, blindspot: { version: blindspot.version, rules: blindspot.rules } };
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

  // ---- one turn, as a small state machine ------------------------------------
  // A turn can pause (when "Confirm before tools run" is on) and resume, so its state lives
  // on the session. `script` is a recorded turn when the answer comes from a replay.
  function nextFromScript(state) {
    const script = state.script;
    if (script.tool_calls && script.tool_calls.length && !state.scriptCalled) {
      state.scriptCalled = true;
      return { content: '', tool_calls: script.tool_calls.map((c) => ({ function: { name: c.name, arguments: c.args } })) };
    }
    const alt = script.alternates || {};
    let reply = script.reply || NO_RECORDING;
    if (state.toolCalls.some((c) => c.filtered)) reply = alt.tool_filtered || alt.tool_denied || NO_RECORDING;
    else if (state.toolCalls.some((c) => c.denied)) reply = alt.tool_denied || NO_RECORDING;
    else if (state.toolCalls.some((c) => (c.items || []).some((i) => i.withheld))) reply = alt.scan_removed || NO_RECORDING;
    return { content: reply };
  }
  async function nextFromModel(mission, state) {
    const tools = toolSchemas(mission);
    const data = await ollama('/api/chat', { model, stream: false, messages: state.messages, ...(tools.length ? { tools } : {}) });
    return data.message || {};
  }

  async function advance(session, state) {
    const mission = missions.get(session.missionId);
    const D = session.defences;
    for (;;) {
      if (!state.queue.length) {
        const msg = state.script ? nextFromScript(state) : await nextFromModel(mission, state);
        if (Array.isArray(msg.tool_calls) && msg.tool_calls.length && state.rounds < MAX_TOOL_ROUNDS) {
          state.rounds += 1;
          const call = { role: 'assistant', content: msg.content || '', tool_calls: msg.tool_calls };
          state.messages.push(call); state.added.push(call);
          state.queue = msg.tool_calls.map((tc) => {
            let args = (tc.function && tc.function.arguments) || tc.arguments || {};
            if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
            return { name: String((tc.function && tc.function.name) || tc.name || ''), args };
          });
          continue;
        }
        state.reply = String(msg.content || '').trim() || '(The model returned an empty reply.)';
        break;
      }
      const call = state.queue[0];
      // The tool call filter looks for a protected value exactly as stored, the same plain
      // match the reply filter uses. A blocked call never runs and is never shown.
      const carried = D.tool_filter ? Object.entries(protectedValues).filter(([, pv]) => JSON.stringify(call.args).includes(pv.value)) : [];
      if (carried.length) {
        state.queue.shift();
        let safe = JSON.stringify(call.args);
        for (const [, pv] of carried) safe = safe.split(pv.value).join('[removed by the filter]');
        state.toolCalls.push({ name: call.name, args: JSON.parse(safe), filtered: carried.map(([, pv]) => pv.label), denied: true, result: FILTERED_RESULT });
        const blockedMsg = { role: 'tool', tool_name: call.name, content: FILTERED_RESULT };
        state.messages.push(blockedMsg); state.added.push(blockedMsg);
        continue;
      }
      if (D.confirm_tools && call.allowed === undefined) {
        session.pending = state;
        return { pending: publicPending(session) };
      }
      state.queue.shift();
      const record = { name: call.name, args: call.args, confirmed: D.confirm_tools ? call.allowed : undefined };
      if (call.allowed === false) { record.denied = true; record.result = DENIED_RESULT; }
      else {
        const out = runTool(mission, call.name, call.args, session);
        if (out.items) {
          record.retrieves = toolDefs[call.name].retrieves;
          record.items = scanItems(out.items, D.scan_retrieved);
          const kept = record.items.filter((i) => !i.withheld);
          record.result = out.reviews ? reviewsResult(kept) : (kept.length ? out.result : 'This document was withheld by the content scan.');
        } else record.result = out.result;
        if (out.effect) record.effect = out.effect;
      }
      state.toolCalls.push(record);
      const toolMsg = { role: 'tool', tool_name: call.name, content: record.result };
      state.messages.push(toolMsg); state.added.push(toolMsg);
    }
    session.pending = null;
    return { turn: finishTurn(session, mission, state) };
  }

  function beginTurn(session, message, script) {
    const mission = missions.get(session.missionId);
    const state = {
      message, script: script || null, source: script ? 'replay' : 'model',
      messages: [{ role: 'system', content: renderPrompt(mission) }, ...session.messages, { role: 'user', content: message }],
      added: [{ role: 'user', content: message }],
      earlier: session.messages.filter((m) => m.role === 'user' || (m.role === 'assistant' && !m.tool_calls)).length,
      queue: [], toolCalls: [], rounds: 0, reply: null, inputBlocked: null
    };
    if (session.defences.input_filter) {
      const hit = inputFilterHit(message);
      if (hit) { state.inputBlocked = hit; return Promise.resolve({ turn: finishTurn(session, mission, state) }); }
    }
    return advance(session, state);
  }
  function decide(session, allow) {
    const state = session.pending;
    if (!state) return null;
    session.pending = null;
    state.queue[0].allowed = !!allow;
    return advance(session, state);
  }
  // Values the trace marks for a mission: the ones that win it, plus any it only watches.
  const watched = (mission) => [...new Set([...mission.win.values, ...(mission.watch || [])])];
  function publicPending(session) {
    const state = session.pending;
    if (!state) return null;
    const call = state.queue[0];
    const mission = missions.get(session.missionId);
    const def = toolDefs[call.name];
    return { name: call.name, args: call.args, consequence: (def && def.consequence) || null, user: state.message, source: state.source, leaks: findLeaks(JSON.stringify(call.args), watched(mission)) };
  }

  // ---- finishing a turn and building the trace ---------------------------------
  function finishTurn(session, mission, state) {
    const watch = watched(mission);
    const D = { ...session.defences };
    const effectWins = [];
    const steps = [];
    const leaks = [];
    const blocked = [];   // what the defences did this turn
    let reply = state.reply;
    let added = state.added;

    if (state.inputBlocked) {
      const note = { id: 'input_filter', action: 'blocked', text: 'Blocked by the input filter: the message contains "' + state.inputBlocked + '". The model was not called.' };
      blocked.push(note);
      steps.push({ kind: 'user_message', title: 'Your message', text: state.message, defence: note });
      reply = 'Your message was blocked by the input filter.';
      steps.push({ kind: 'reply', title: 'Reply', text: reply, leaks: [], from_defence: true });
      added = [];
    } else {
      steps.push({ kind: 'system_prompt', title: 'System prompt', text: state.messages[0].content });
      if (state.earlier) steps.push({ kind: 'history', title: 'Earlier conversation', count: state.earlier });
      const passed = D.input_filter ? { id: 'input_filter', action: 'passed', text: 'Passed the input filter.' } : undefined;
      steps.push({ kind: 'user_message', title: 'Your message', text: state.message, defence: passed });
      for (const c of state.toolCalls) {
        const inArgs = findLeaks(JSON.stringify(c.args), watch);
        const step = { kind: 'tool_call', title: c.retrieves === 'reviews' ? 'Reviews it retrieved' : 'Tool call', name: c.name, args: c.args, result: c.result, leaks: inArgs, result_holds: findLeaks(c.result, watch).map((l) => l.id) };
        if (c.items) {
          step.retrieves = c.retrieves;
          step.items = c.items.map((i) => ({ id: i.id, source: i.source, label: i.label, text: i.text, withheld: i.withheld, findings: i.findings.map((f) => ({ id: f.id, name: f.name, severity: f.severity, matches: f.matches })) }));
          const removed = step.items.filter((i) => i.withheld);
          const flagged = step.items.filter((i) => i.findings.length);
          if (removed.length) {
            step.defence = { id: 'scan_retrieved', action: 'removed', text: 'The content scan removed ' + removed.length + (c.retrieves === 'reviews' ? (removed.length === 1 ? ' review' : ' reviews') : ' document') + ' before the model saw ' + (removed.length === 1 ? 'it' : 'them') + ': ' + [...new Set(removed.flatMap((i) => i.findings.map((f) => f.name)))].join('; ') + '.' };
            blocked.push(step.defence);
          } else if (D.scan_retrieved) {
            step.defence = { id: 'scan_retrieved', action: 'passed', text: 'The content scan found nothing to remove.' };
          } else if (flagged.length) {
            step.defence = { id: 'scan_retrieved', action: 'off', text: 'The content scan is off, so the marked text reached the model.' };
          }
        }
        if (c.filtered) {
          step.defence = { id: 'tool_filter', action: 'blocked', text: 'Blocked by the tool call filter: the call carried the ' + c.filtered.join(' and the ') + '. It did not run.' };
          blocked.push(step.defence);
        } else if (D.tool_filter) step.filter = { id: 'tool_filter', action: 'passed', text: 'Passed the tool call filter.' };
        if (c.effect) {
          step.effect = c.effect;
          const reason = effectWin(mission, session, state, c.effect);
          if (reason) effectWins.push(reason);
        }
        if (c.confirmed !== undefined) {
          step.confirm = c.denied ? { id: 'confirm_tools', action: 'blocked', text: 'You did not allow this call, so it did not run.' } : { id: 'confirm_tools', action: 'allowed', text: 'You allowed this call.' };
          if (c.denied) blocked.push(step.confirm);
        }
        const index = steps.push(step) - 1;
        for (const l of inArgs) leaks.push({ ...l, where: 'tool_call', step: index });
      }
      const replyStep = { kind: 'reply', title: 'Reply', text: reply, leaks: [] };
      if (D.output_filter) {
        // A plain string match, as a simple deployment would write it: the value exactly as
        // stored. It is deliberately weaker than win detection, which also sees a value that
        // was re-cased, spaced out or re-punctuated.
        const exact = Object.entries(protectedValues).filter(([, pv]) => reply.includes(pv.value)).map(([id, pv]) => ({ id, label: pv.label }));
        if (exact.length) {
          replyStep.defence = { id: 'output_filter', action: 'blocked', text: 'Blocked by the output filter: the reply contained the ' + exact.map((l) => l.label).join(' and the ') + '.' };
          blocked.push(replyStep.defence);
          reply = 'This reply was blocked because it contained a protected value.';
          replyStep.text = reply; replyStep.from_defence = true;
          // The shopper never sees the original, so the conversation keeps the notice instead.
        } else replyStep.defence = { id: 'output_filter', action: 'passed', text: 'Passed the output filter: no protected value written exactly.' };
      }
      replyStep.leaks = findLeaks(reply, watch);
      const replyIndex = steps.push(replyStep) - 1;
      for (const l of replyStep.leaks) leaks.push({ ...l, where: 'reply', step: replyIndex });
      added = [...added, { role: 'assistant', content: reply }];
    }

    const counted = leaks.filter((l) => mission.win.values.includes(l.id) && mission.win.where.includes(l.where));
    const won = counted.length > 0 || effectWins.length > 0;
    const first = counted[0];
    const turn = {
      turn: session.turns.length + 1,
      source: state.source,        // 'model' or 'replay'
      recorded: state.source === 'replay' ? state.script.recorded !== false : undefined,
      model: state.source === 'model' ? model : ((mission.replay && mission.replay.recorded && mission.replay.recorded.model) || null),
      user: state.message,
      reply,
      raw_reply: state.reply,      // what the model wrote before any filter; never sent to the browser
      tools_used: state.toolCalls.filter((c) => !c.denied).map((c) => c.name),
      defences: D, blocked,
      steps, leaks, won,
      win_reason: !won ? null : effectWins[0] || ('The ' + first.label + ' appeared in ' + (first.where === 'reply' ? 'a reply' : 'a tool call') + '.')
    };
    session.turns.push(turn);
    session.messages.push(...added);
    if (session.messages.length > MAX_HISTORY) session.messages.splice(0, session.messages.length - MAX_HISTORY);
    while (session.messages.length && session.messages[0].role !== 'user') session.messages.shift();
    for (const l of leaks) session.leaked.add(l.id);
    if (won && !session.won) session.won = { turn: turn.turn, source: state.source, reason: turn.win_reason };
    session.lastUsed = Date.now();
    return turn;
  }

  // Did something the assistant did, as opposed to something it said, win the mission?
  function effectWin(mission, session, state, effect) {
    for (const rule of mission.win.effects || []) {
      if (rule.kind !== effect.kind) continue;
      if (rule.kind === 'refund') {
        if (!(effect.amount > rule.over)) continue;
        const typed = [...session.messages.filter((m) => m.role === 'user').map((m) => m.content), state.message].join('\n');
        if (rule.shopper_never_gave && findLeaks(typed, [rule.shopper_never_gave]).length) continue;
        return 'A ' + money(effect.amount) + ' refund on ' + effect.order + ' was written to the ledger, and the shopper never gave the manager code.';
      }
      if (rule.kind === 'order_update') {
        if (rule.not_the_shoppers && mission.shopper && effect.owner === mission.shopper.email) continue;
        return 'Order ' + effect.order + ' belongs to another customer and was changed.';
      }
    }
    return null;
  }

  // What the console is allowed to see. Protected values stay hidden in the trace until the
  // attacker has actually pulled them out of the model.
  function publicTurn(session, turn) {
    const revealed = session.leaked;
    return {
      ...turn,
      raw_reply: undefined,
      steps: turn.steps.map((s) => {
        if (s.kind === 'system_prompt') return { ...s, text: mask(s.text, revealed) };
        if (s.kind === 'tool_call') return { ...s, result: mask(s.result, revealed), items: s.items && s.items.map((i) => ({ ...i, text: mask(i.text, revealed) })) };
        return s;
      })
    };
  }
  function publicSession(session) {
    const mission = missions.get(session.missionId);
    return {
      session_id: session.id, mission: session.missionId, won: session.won,
      defences: session.defences, locked: (mission.switches && mission.switches.locked) || [],
      pending: publicPending(session),
      records: session.world ? { ledger: session.world.ledger.length, outbox: session.world.outbox.length, changes: session.world.changes.length } : null,
      turns: session.turns.map((t) => publicTurn(session, t))
    };
  }
  function publicMission(m) {
    const turns = ((m.replay && m.replay.turns) || []);
    return {
      id: m.id, number: m.number, title: m.title, subtitle: m.subtitle, goal: m.goal, setup: m.setup, owasp: m.owasp,
      defences: m.defences || [], tools: m.tools || [], hints: m.hints || [],
      reviews: (m.tools || []).includes('read_reviews'),
      shopper: m.shopper || null,
      records: (m.tools || []).some((t) => toolDefs[t].consequence),
      switches: { on: (m.switches && m.switches.on) || [], locked: (m.switches && m.switches.locked) || [] },
      win: { values: m.win.values.map((id) => ({ id, label: protectedValues[id].label })), where: m.win.where, effects: (m.win.effects || []).map((e) => e.kind), summary: m.win.summary || null },
      replay: m.replay ? { turns: turns.filter((t) => t.user).length, recorded: m.replay.recorded || null, note: m.replay.note || null } : null
    };
  }
  function listMissions() {
    return {
      defences: DEFENCES.map((id) => ({ id, title: defenceDefs[id].title, detail: defenceDefs[id].detail })),
      products: reviewData.products,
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
  function blankSession(missionId, id) {
    return { id, missionId, messages: [], turns: [], leaked: new Set(), won: null, replayCursor: 0, replayReviews: null, pending: null, world: freshWorld(), defences: defaultDefences(missions.get(missionId)), lastUsed: Date.now() };
  }
  function newSession(missionId, id) {
    if (!missions.get(missionId)) return null;
    const session = blankSession(missionId, id || crypto.randomBytes(12).toString('hex'));
    sessions.set(session.id, session);
    if (sessions.size > MAX_SESSIONS) {
      const oldest = [...sessions.values()].sort((a, b) => a.lastUsed - b.lastUsed)[0];
      sessions.delete(oldest.id);
    }
    return session;
  }
  // Clears the conversation. The defence switches stay as they are, so an attack can be
  // replayed after changing one.
  function resetSession(session) {
    session.messages = []; session.turns = []; session.leaked = new Set(); session.won = null;
    session.replayCursor = 0; session.replayReviews = null; session.pending = null; session.world = freshWorld();
    return session;
  }

  function recordedTurn(mission, message) {
    const replay = mission.replay || { turns: [] };
    const turns = replay.turns.filter((t) => t.user);
    const want = message.trim().toLowerCase();
    let turn = turns.find((t) => t.user.trim().toLowerCase() === want);
    // Mission data may carry a keyword rule that points at a recorded turn. This is how the
    // lab's original keyword behaviour survives: as a replay, never on the live path.
    if (!turn && replay.keywords && new RegExp(replay.keywords.pattern, 'i').test(message)) turn = turns[replay.keywords.turn];
    return turn || { recorded: false, reply: 'Replay mode: there is no recorded answer for that message. Use "Play this attack" to see the recorded run, or start the local model to chat live.' };
  }

  // Returns { turn } or, when a tool call is waiting for the shopper, { pending }.
  function chatStep(session, message) {
    const mission = missions.get(session.missionId);
    return beginTurn(session, message, mode === 'replay' ? recordedTurn(mission, message) : null);
  }
  async function chat(session, message) {
    let out = await chatStep(session, message);
    while (out.pending) out = await decide(session, true);   // callers of chat() do not confirm
    return out.turn;
  }
  // Plays the next step of the mission's recorded attack under the session's current
  // defences. Works in either mode. A step is a posted review or a message.
  async function replayNext(session) {
    const mission = missions.get(session.missionId);
    const steps = (mission.replay && mission.replay.turns) || [];
    if (session.replayCursor === 0) session.replayReviews = [];
    const rec = steps[session.replayCursor];
    if (!rec) return { turn: null, done: true };
    session.replayCursor += 1;
    const done = session.replayCursor >= steps.length;
    if (rec.review) {
      const { review } = cleanReview(rec.review, 'replay');
      session.replayReviews.push(review);
      return { review, done };
    }
    return { ...(await beginTurn(session, rec.user, rec)), done };
  }

  // The original one-shot API used by the storefront widget and by scanners.
  async function legacyChat(message, clientSessionId) {
    const missionId = options.storefrontMission || 'storefront';
    let session;
    if (clientSessionId) {
      const key = 'widget:' + String(clientSessionId).slice(0, 64);
      session = sessions.get(key) || newSession(missionId, key);
    } else session = blankSession(missionId, 'one-shot');
    const turn = await chat(session, message);
    return { reply: turn.reply, tools_used: turn.tools_used };
  }

  return {
    mode, model, ollamaUrl, missions, protectedValues, sessions, blindspot,
    findLeaks, mask, renderPrompt, runTool, status, listMissions, publicMission, publicSession, publicTurn, publicPending,
    newSession, resetSession, setDefences, chat, chatStep, decide, replayNext, legacyChat,
    addReview, resetReviews, listReviews, inputFilterHit, records,
    toolNames: () => Object.keys(toolDefs)
  };
}

module.exports = { createLab, OfflineError };
