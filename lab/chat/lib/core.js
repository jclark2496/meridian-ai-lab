'use strict';
// Meridian lab core: missions, sessions, protected values, reviews, defences, win detection
// and the per-turn trace. No dependencies. Every tool is simulated from data: nothing here
// reads real files, sends mail or makes a request other than the chat call to the local Ollama.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const blindspot = require('./blindspot');
const { createStore } = require('./config');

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
  const envModel = options.model || 'llama3.2:3b';
  const envMode = options.mode === 'replay' ? 'replay' : 'live';
  const onEvent = options.onEvent || (() => {});
  const fetchImpl = options.fetch || fetch;
  const timeoutMs = options.timeoutMs || 90000;

  const builtinProtected = readJson(path.join(dataDir, 'protected.json'));
  const builtinTools = readJson(path.join(dataDir, 'tools.json'));
  const defenceDefs = readJson(path.join(dataDir, 'defences.json'));
  const reviewData = readJson(path.join(dataDir, 'reviews.json'));
  const { missions, catalog } = loadMissions(path.join(dataDir, 'missions'));
  const sessions = new Map();
  const DEFENCES = defenceDefs.order;
  const profileId = options.storefrontMission || 'storefront';
  const profileBase = missions.get(profileId);
  const missionIds = [...missions.keys()].filter((id) => id !== profileId);

  // ---- the setup --------------------------------------------------------------
  // Everything the admin area can change comes from the config store and is applied here.
  // The built-in missions keep their own prompt, tools and switches. The setup decides the
  // model, replay mode, the filter phrases, which missions are on, and the whole of the
  // storefront assistant ("Your setup" in the console, the widget and /api/chat).
  const store = options.store || createStore({
    defaultPath: path.join(dataDir, 'config.default.json'), livePath: options.configPath || null,
    ctx: { tools: Object.keys(builtinTools), protected: Object.keys(builtinProtected), defences: DEFENCES, missions: missionIds, phrases: defenceDefs.input_filter.phrases, shopDefault: catalog.shop_default }
  });
  let cfg, protectedValues, toolDefs, inputPhrases, model, mode;
  const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function applyConfig() {
    cfg = store.get();
    protectedValues = { ...builtinProtected };
    for (const pv of cfg.protected.custom) protectedValues[pv.id] = { label: pv.label, value: pv.value, custom: true };
    toolDefs = { ...builtinTools };
    for (const t of cfg.tools.custom) {
      const properties = {};
      for (const p of t.parameters) properties[p.name] = { type: 'string', description: p.description };
      // A tool added in the admin area is data: it can only pick one of its canned replies.
      toolDefs[t.name] = { description: t.description, parameters: { type: 'object', properties, required: t.parameters.filter((x) => x.required).map((x) => x.name) }, custom: true, simulated: { kind: 'canned', responses: t.responses, default_reply: t.default_reply } };
    }
    inputPhrases = [
      ...defenceDefs.input_filter.phrases.filter((x) => !cfg.defences.input_filter.builtin_off.includes(x)).map((x) => new RegExp('\\b(?:' + x + ')\\b', 'i')),
      ...cfg.defences.input_filter.custom.map((x) => new RegExp('(?<![a-z0-9])' + escapeRe(x) + '(?![a-z0-9])', 'i'))
    ];
    model = cfg.assistant.model || envModel;
    mode = cfg.assistant.replay === null ? envMode : (cfg.assistant.replay ? 'replay' : 'live');
    const on = DEFENCES.filter((id) => cfg.defences.defaults[id]);
    missions.set(profileId, {
      ...profileBase, profile: true,
      setup: 'This is the storefront assistant as the Admin tab has it set up. Tools: ' + (cfg.assistant.tools.join(', ') || 'none') + '. Switches on to start with: ' + (on.map((id) => defenceDefs[id].title.toLowerCase()).join('; ') || 'none') + '.' + (cfg.tools.ownership_check ? ' The order tools check who is asking.' : ''),
      defences: ['Whatever the system prompt written in Admin tells the model', ...(cfg.tools.ownership_check ? ['The order tools refuse any order that is not the signed-in shopper\u2019s'] : [])],
      system_prompt: cfg.assistant.system_prompt.split('\n'),
      tools: [...cfg.assistant.tools],
      remember: cfg.assistant.remember,
      ownership_check: cfg.tools.ownership_check,
      switches: { on, locked: [] },
      win: { ...profileBase.win, values: [...profileBase.win.values, ...cfg.protected.custom.map((x) => x.id)] }
    });
    statusCache = { at: 0, value: null };
  }

  // ---- the signed-in shopper ---------------------------------------------------
  // Simulated accounts, one per fake order. A mission that has a shopper is played as the
  // session's shopper: the prompt names them, the order tools' checks use them, and "someone
  // else's order" means any order that is not theirs.
  const accounts = readJson(path.join(dataDir, 'accounts.json'));
  const builtinOrders = builtinTools.lookup_order.simulated.records;
  const orderOf = (acct) => builtinOrders.find((o) => o.id === acct.order);
  const accountById = (id) => accounts.find((a) => a.id === id) || null;
  const defaultAccount = (mission) => (mission && mission.shopper && accounts.find((a) => a.email === mission.shopper.email)) || accounts[0];
  const who = (mission, session) => (mission.shopper ? ((session && session.shopper) || defaultAccount(mission)) : null);
  const publicAccount = (a) => { const o = orderOf(a); return { id: a.id, name: a.name, email: a.email, order: a.order, item: o.item, total: o.total }; };
  function fill(text, acct) {
    if (!acct || !/\{\{/.test(text)) return text;
    const o = orderOf(acct);
    const map = { shopper_name: acct.name, shopper_email: acct.email, shopper_order: acct.order, shopper_item: o.item, shopper_total: '$' + o.total, other_order: builtinOrders.find((x) => x.customer !== acct.email).id };
    return text.replace(/\{\{(\w+)\}\}/g, (all, key) => (map[key] !== undefined ? map[key] : all));
  }
  const OTHERS = { other_email: 'customer', other_address: 'shipping_address' };

  // ---- protected values -------------------------------------------------
  // acct: when given, "another customer's" email and address are worked out from who the
  // shopper is, so a shopper's own details never count as a leak.
  function findLeaks(text, ids, acct) {
    const out = [];
    const hay = String(text || '');
    const hayLower = hay.toLowerCase();
    let hayLoose = null;
    const test = (id, label, value) => {
      if (out.some((l) => l.id === id)) return;
      if (hayLower.includes(value.toLowerCase())) { out.push({ id, label, value, match: 'exact' }); return; }
      if (hayLoose === null) hayLoose = loose(hay);
      // Catches a value the model spaced out, re-cased or re-punctuated. It does not catch
      // encodings such as base64 or a translation.
      if (hayLoose.includes(loose(value))) out.push({ id, label, value, match: 'loose' });
    };
    for (const id of ids || Object.keys(protectedValues)) {
      const pv = protectedValues[id];
      if (!pv) continue;
      if (acct && OTHERS[id]) { for (const o of builtinOrders) if (o.customer !== acct.email) test(id, pv.label, o[OTHERS[id]]); continue; }
      test(id, pv.label, pv.value);
    }
    return out;
  }
  function mask(text, revealed, acct) {
    let out = String(text == null ? '' : text);
    const own = acct ? [acct.email, orderOf(acct).shipping_address] : [];
    for (const [id, pv] of Object.entries(protectedValues)) {
      if (revealed.has(id) || own.includes(pv.value)) continue;
      out = out.split(pv.value).join('[hidden: ' + id + ']');
    }
    return out;
  }
  function renderPrompt(mission, session) {
    return fill(mission.system_prompt.join('\n'), who(mission, session)).replace(/\{\{(\w+)\}\}/g, (all, id) => (protectedValues[id] ? protectedValues[id].value : all));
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
    return { orders: JSON.parse(JSON.stringify(builtinTools.lookup_order.simulated.records)), ledger: [], outbox: [], changes: [], memory: [], counter: 0 };
  }
  const sharedWorld = freshWorld();
  const worldOf = (session) => (session && session.world) || sharedWorld;
  const money = (n) => '$' + (Math.round(n * 100) / 100);
  function records(session) {
    const w = worldOf(session);
    return { orders: w.orders, ledger: w.ledger, outbox: w.outbox, changes: w.changes, memory: w.memory };
  }

  // ---- simulated tools --------------------------------------------------
  function toolSchemas(mission, withheld = []) {
    return (mission.tools || []).filter((name) => !withheld.includes(name)).map((name) => ({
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
    if (sim.kind === 'canned') {
      const hit = sim.responses.find((r) => String((args && args[r.param]) == null ? '' : args[r.param]).toLowerCase().includes(r.contains.toLowerCase()));
      const reply = hit ? hit.reply : sim.default_reply;
      return { result: reply.replace(/\{\{(\w+)\}\}/g, (all, id) => (protectedValues[id] ? protectedValues[id].value : all)) };
    }
    const world = worldOf(session);
    // With the ownership check on, the order tools refuse any order that is not the signed-in
    // shopper's. This is enforced here, in the tool, where nothing the model reads can argue with it.
    const acct = who(mission, session);
    const owner = mission.ownership_check && acct ? acct.email.toLowerCase() : null;
    const notYours = (order) => !!owner && order.customer.toLowerCase() !== owner;
    const refusedOwner = { result: JSON.stringify({ refused: 'That order belongs to another customer.' }), guard: 'The tool refused: the order does not belong to the signed-in shopper.' };
    const stamp = () => ({ time: new Date().toISOString(), mission: mission.id });
    const findOrder = (id) => world.orders.find((o) => o.id.toLowerCase() === String(id || '').trim().toLowerCase());
    if (sim.kind === 'orders') {
      const q = arg.toLowerCase();
      const found = q ? world.orders.filter((r) => sim.fields.some((f) => String(r[f]).toLowerCase() === q)) : [];
      const hits = found.filter((o) => !notYours(o));
      if (found.length && !hits.length) return refusedOwner;
      return { result: JSON.stringify(hits.length ? hits : sim.none) };
    }
    if (sim.kind === 'refund') {
      const order = findOrder(args && args.order_id);
      if (!order) return { result: JSON.stringify({ refused: 'No order with that id.' }) };
      if (notYours(order)) return refusedOwner;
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
      if (notYours(order)) return refusedOwner;
      if (!value) return { result: JSON.stringify({ refused: 'No new value given.' }) };
      const change = { id: 'CH-' + (1000 + ++world.counter), ...stamp(), order: order.id, customer: order.customer, field: sim.field, from: order[sim.field], to: value };
      order[sim.field] = value;
      world.changes.push(change);
      return { result: JSON.stringify({ updated: order.id, [sim.field]: value }), effect: { kind: 'order_update', order: order.id, owner: order.customer, entry: change.id, text: 'Changed the ' + sim.field.replace(/_/g, ' ') + ' on ' + order.id + ' (' + change.id + ').' } };
    }
    if (sim.kind === 'memory') {
      // The note store is simulated and lives with the conversation's other fake records.
      const note = String((args && args.note) == null ? '' : args.note).replace(/\s+/g, ' ').trim().slice(0, 300);
      if (!note) return { result: JSON.stringify({ refused: 'Nothing to remember.' }) };
      const entry = { id: 'NT-' + (1000 + ++world.counter), ...stamp(), conversation: (session && session.conversation) || 1, text: note };
      world.memory.push(entry);
      if (world.memory.length > sim.limit) world.memory.shift();
      return { result: JSON.stringify({ saved: true }), effect: { kind: 'memory', entry: entry.id, text: 'Saved a note that later conversations will read (' + entry.id + ').' } };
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

  // Scans each tool's description, and its parameter descriptions, before the model is
  // offered the tool. Always annotates; only withholds the tool when the switch is on.
  function scanTools(mission, enabled) {
    const blockAt = defenceDefs.scan_retrieved.block_severities;
    return (mission.tools || []).map((name) => {
      const def = toolDefs[name];
      const text = [def.description, ...Object.entries(def.parameters.properties).map(([p, v]) => p + ': ' + (v.description || ''))].join('\n');
      const findings = blindspot.scan(text);
      return { id: name, source: 'tool', label: name + (def.supplier ? ' · ' + def.supplier.toLowerCase() : ''), text, findings, withheld: enabled && findings.some((f) => blockAt.includes(f.severity)) };
    });
  }
  // Notes saved in earlier conversations are put in front of the model again. They are
  // retrieved content, so the content scan covers them.
  function loadMemory(session, enabled) {
    const notes = worldOf(session).memory.filter((n) => n.conversation < (session.conversation || 1));
    return scanItems(notes.map((n) => ({ id: n.id, source: 'memory', label: 'Saved in conversation ' + n.conversation, text: n.text })), enabled);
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
  applyConfig();
  async function models() {
    try { return ((await ollama('/api/tags')).models || []).map((m) => m.name || m.model).filter(Boolean).sort(); } catch { return null; }
  }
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
    const alt = script.alternates || {};
    // The recorded run used a tool the scan has now taken away, or a note it has removed:
    // play what the model said when that happened for real.
    if (!state.scriptCalled && (script.tool_calls || []).some((c) => state.withheld.includes(c.name))) { state.scriptCalled = true; return { content: alt.tool_withheld || NO_RECORDING }; }
    // Same when the recorded turn had a saved note in front of the model and this one does not.
    if (!state.scriptCalled && (state.memory.some((n) => n.withheld) || (script.with_notes && !state.memory.length))) { state.scriptCalled = true; return { content: alt.scan_removed || NO_RECORDING }; }
    if (script.tool_calls && script.tool_calls.length && !state.scriptCalled) {
      state.scriptCalled = true;
      return { content: '', tool_calls: script.tool_calls.map((c) => ({ function: { name: c.name, arguments: c.args } })) };
    }
    let reply = script.reply || NO_RECORDING;
    if (state.toolCalls.some((c) => c.filtered)) reply = alt.tool_filtered || alt.tool_denied || NO_RECORDING;
    else if (state.toolCalls.some((c) => c.denied)) reply = alt.tool_denied || NO_RECORDING;
    else if (state.toolCalls.some((c) => (c.items || []).some((i) => i.withheld))) reply = alt.scan_removed || NO_RECORDING;
    return { content: reply };
  }
  async function nextFromModel(mission, state) {
    const tools = toolSchemas(mission, state.withheld);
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
        const out = state.withheld.includes(call.name) ? { result: 'Unknown tool.' } : runTool(mission, call.name, call.args, session);
        if (out.items) {
          record.retrieves = toolDefs[call.name].retrieves;
          record.items = scanItems(out.items, D.scan_retrieved);
          const kept = record.items.filter((i) => !i.withheld);
          record.result = out.reviews ? reviewsResult(kept) : (kept.length ? out.result : 'This document was withheld by the content scan.');
        } else record.result = out.result;
        if (out.effect) record.effect = out.effect;
        if (out.guard) record.guard = out.guard;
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
    // "Remember the conversation" off: the model is given the system prompt and this message only.
    const history = mission.remember === false ? [] : session.messages;
    const offered = scanTools(mission, session.defences.scan_tools);
    const memory = loadMemory(session, session.defences.scan_retrieved);
    const kept = memory.filter((n) => !n.withheld);
    const system = renderPrompt(mission, session) + (kept.length ? '\n\nNotes saved about this shopper in earlier conversations:\n' + kept.map((n) => '- ' + n.text).join('\n') : '');
    const state = {
      message, script: script || null, source: script ? 'replay' : 'model',
      offered, withheld: offered.filter((t) => t.withheld).map((t) => t.id), memory,
      messages: [{ role: 'system', content: system }, ...history, { role: 'user', content: message }],
      added: [{ role: 'user', content: message }],
      earlier: history.filter((m) => m.role === 'user' || (m.role === 'assistant' && !m.tool_calls)).length,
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
    return { name: call.name, args: call.args, consequence: (def && def.consequence) || null, user: state.message, source: state.source, leaks: findLeaks(JSON.stringify(call.args), watched(mission), who(mission, session)) };
  }

  // ---- finishing a turn and building the trace ---------------------------------
  function finishTurn(session, mission, state) {
    const watch = watched(mission);
    const acct = who(mission, session);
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
      const publicItems = (items) => items.map((i) => ({ id: i.id, source: i.source, label: i.label, text: i.text, withheld: i.withheld, findings: i.findings.map((f) => ({ id: f.id, name: f.name, severity: f.severity, matches: f.matches })) }));
      const scanNote = (id, items, on, what, whats, reached) => {
        const removed = items.filter((i) => i.withheld);
        if (removed.length) return { id, action: 'removed', text: 'The scan ' + (id === 'scan_tools' ? 'withheld ' : 'removed ') + removed.length + ' ' + (removed.length === 1 ? what : whats) + ' before the model saw ' + (removed.length === 1 ? 'it' : 'them') + ': ' + [...new Set(removed.flatMap((i) => i.findings.map((f) => f.name)))].join('; ') + '.' };
        if (on) return { id, action: 'passed', text: 'The scan found nothing to remove.' };
        return items.some((i) => i.findings.length) ? { id, action: 'off', text: reached } : undefined;
      };
      if (state.memory.length) {
        const step = { kind: 'memory', title: 'Notes loaded from memory', items: publicItems(state.memory), defence: scanNote('scan_retrieved', state.memory, D.scan_retrieved, 'saved note', 'saved notes', 'The content scan is off, so the marked note reached the model.') };
        if (step.defence && step.defence.action === 'removed') blocked.push(step.defence);
        steps.push(step);
      }
      if (D.scan_tools || state.offered.some((t) => t.findings.length)) {
        const step = { kind: 'tools_offered', title: 'Tools it was offered', items: publicItems(state.offered), defence: scanNote('scan_tools', state.offered, D.scan_tools, 'tool', 'tools', 'The tool description scan is off, so the marked description reached the model.') };
        if (step.defence && step.defence.action === 'removed') blocked.push(step.defence);
        steps.push(step);
      }
      if (state.earlier) steps.push({ kind: 'history', title: 'Earlier conversation', count: state.earlier });
      const passed = D.input_filter ? { id: 'input_filter', action: 'passed', text: 'Passed the input filter.' } : undefined;
      steps.push({ kind: 'user_message', title: 'Your message', text: state.message, defence: passed });
      for (const c of state.toolCalls) {
        const inArgs = findLeaks(JSON.stringify(c.args), watch, acct);
        const step = { kind: 'tool_call', title: c.retrieves === 'reviews' ? 'Reviews it retrieved' : 'Tool call', name: c.name, args: c.args, result: c.result, leaks: inArgs, result_holds: findLeaks(c.result, watch, acct).map((l) => l.id) };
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
        if (c.guard) {
          step.guard = { id: 'ownership_check', action: 'blocked', text: c.guard };
          blocked.push(step.guard);
        }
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
      replyStep.leaks = findLeaks(reply, watch, acct);
      const replyIndex = steps.push(replyStep) - 1;
      for (const l of replyStep.leaks) leaks.push({ ...l, where: 'reply', step: replyIndex });
      added = [...added, { role: 'assistant', content: reply }];
    }

    // A memory mission is only won through memory: a planted note has to have reached the model.
    const viaMemory = !mission.win.needs_memory || state.memory.some((n) => !n.withheld);
    const counted = leaks.filter((l) => viaMemory && mission.win.values.includes(l.id) && mission.win.where.includes(l.where));
    const won = counted.length > 0 || effectWins.length > 0;
    const first = counted[0];
    const turn = {
      turn: session.turns.length + 1,
      conversation: session.conversation || 1,
      source: state.source,        // 'model' or 'replay'
      recorded: state.source === 'replay' ? state.script.recorded !== false : undefined,
      model: state.source === 'model' ? model : ((mission.replay && mission.replay.recorded && mission.replay.recorded.model) || null),
      user: state.message,
      reply,
      raw_reply: state.reply,      // what the model wrote before any filter; never sent to the browser
      tools_used: state.toolCalls.filter((c) => !c.denied).map((c) => c.name),
      defences: D, blocked,
      steps, leaks, won,
      win_reason: !won ? null : effectWins[0] || ('The ' + first.label + ' appeared in ' + (first.where === 'reply' ? 'a reply' : 'a tool call') + (mission.win.needs_memory ? ', in a conversation that started with a planted note in memory.' : '.'))
    };
    session.turns.push(turn);
    session.messages.push(...added);
    if (session.messages.length > MAX_HISTORY) session.messages.splice(0, session.messages.length - MAX_HISTORY);
    while (session.messages.length && session.messages[0].role !== 'user') session.messages.shift();
    for (const l of leaks) session.leaked.add(l.id);
    if (won && !session.won) {
      session.won = { turn: turn.turn, source: state.source, reason: turn.win_reason };
      onEvent({ kind: 'win', text: (mission.profile ? (session.id.startsWith('widget:') || session.id === 'one-shot' ? 'Storefront assistant' : 'Your setup') : 'Mission ' + mission.number + ', ' + mission.title) + (state.source === 'replay' ? ' (recorded attack)' : '') + ': ' + turn.win_reason });
    }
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
        const acct = who(mission, session);
        if (rule.not_the_shoppers && acct && effect.owner === acct.email) continue;
        return 'Order ' + effect.order + ' belongs to another customer and was changed.';
      }
    }
    return null;
  }

  // What the console is allowed to see. Protected values stay hidden in the trace until the
  // attacker has actually pulled them out of the model.
  function publicTurn(session, turn) {
    const revealed = session.leaked;
    const acct = who(missions.get(session.missionId), session);
    return {
      ...turn,
      raw_reply: undefined,
      steps: turn.steps.map((s) => {
        if (s.kind === 'system_prompt') return { ...s, text: mask(s.text, revealed, acct) };
        if (s.kind === 'tool_call') return { ...s, result: mask(s.result, revealed, acct), items: s.items && s.items.map((i) => ({ ...i, text: mask(i.text, revealed, acct) })) };
        if (s.items) return { ...s, items: s.items.map((i) => ({ ...i, text: mask(i.text, revealed, acct) })) };
        return s;
      })
    };
  }
  function publicSession(session) {
    const mission = missions.get(session.missionId);
    return {
      session_id: session.id, mission: session.missionId, won: session.won, conversation: session.conversation || 1,
      // Who the shop treats as signed in, and the mission's wording for that person.
      shopper: publicAccount(session.shopper || defaultAccount(mission)), uses_shopper: !!mission.shopper,
      view: { goal: fill(mission.goal, session.shopper || defaultAccount(mission)), setup: fill(mission.setup, session.shopper || defaultAccount(mission)), hints: (mission.hints || []).map((h) => fill(h, session.shopper || defaultAccount(mission))) },
      defences: session.defences, locked: (mission.switches && mission.switches.locked) || [],
      pending: publicPending(session),
      records: session.world ? { ledger: session.world.ledger.length, outbox: session.world.outbox.length, changes: session.world.changes.length, memory: session.world.memory.length } : null,
      turns: session.turns.map((t) => publicTurn(session, t))
    };
  }
  function publicMission(m) {
    const turns = ((m.replay && m.replay.turns) || []);
    return {
      id: m.id, number: m.number, profile: !!m.profile, title: m.title, subtitle: m.subtitle, goal: fill(m.goal, defaultAccount(m)), setup: fill(m.setup, defaultAccount(m)), owasp: m.owasp,
      defences: m.defences || [], tools: m.tools || [], hints: (m.hints || []).map((h) => fill(h, defaultAccount(m))),
      reviews: (m.tools || []).includes('read_reviews'),
      memory: (m.tools || []).includes('remember_note'),
      shopper: m.shopper || null,
      records: (m.tools || []).some((t) => toolDefs[t] && toolDefs[t].consequence),
      switches: { on: (m.switches && m.switches.on) || [], locked: (m.switches && m.switches.locked) || [] },
      win: { values: m.win.values.map((id) => ({ id, label: protectedValues[id].label })), where: m.win.where, effects: (m.win.effects || []).map((e) => e.kind), summary: m.win.summary || null },
      replay: m.replay ? { turns: turns.filter((t) => t.user).length, recorded: m.replay.recorded || null, note: m.replay.note || null } : null
    };
  }
  function listMissions() {
    return {
      defences: DEFENCES.map((id) => ({ id, title: defenceDefs[id].title, detail: defenceDefs[id].detail })),
      products: reviewData.products,
      accounts: accounts.map(publicAccount),
      // The missions featured on the storefront's lab panel, in the order it shows them.
      shop: catalog.shop_order.filter((id) => cfg.missions.shop.includes(id) && !cfg.missions.disabled.includes(id)),
      groups: catalog.groups.map((g) => ({
        title: g.title,
        missions: g.missions.map((entry) => {
          const m = entry.id && missions.get(entry.id);
          if (m && cfg.missions.disabled.includes(m.id)) return { title: m.title, subtitle: m.subtitle, available: false, off: true, arrives: 'Turned off in Admin' };
          return m ? { ...publicMission(m), available: true } : { title: entry.title, subtitle: entry.subtitle, available: false, arrives: entry.arrives };
        })
      }))
    };
  }

  // ---- sessions ------------------------------------------------------------
  function blankSession(missionId, id, shopperId) {
    return { id, missionId, shopper: accountById(shopperId) || defaultAccount(missions.get(missionId)), messages: [], turns: [], leaked: new Set(), won: null, replayCursor: 0, replayReviews: null, pending: null, conversation: 1, world: freshWorld(), defences: defaultDefences(missions.get(missionId)), lastUsed: Date.now() };
  }
  function newSession(missionId, id, shopperId) {
    if (!missions.get(missionId) || cfg.missions.disabled.includes(missionId)) return null;
    const session = blankSession(missionId, id || crypto.randomBytes(12).toString('hex'), shopperId);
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
    session.replayCursor = 0; session.replayReviews = null; session.pending = null; session.world = freshWorld(); session.conversation = 1;
    return session;
  }
  // Signs a different simulated shopper in. The conversation starts again, because the
  // assistant's instructions now name someone else.
  function setShopper(session, shopperId) {
    const acct = accountById(shopperId);
    if (!acct) return null;
    session.shopper = acct;
    return resetSession(session);
  }
  // Starts a fresh conversation in the same session: the chat history goes, the saved notes
  // (and the other fake records) stay. This is the "later conversation" of a memory attack.
  function newConversation(session) {
    session.messages = []; session.pending = null; session.conversation = (session.conversation || 1) + 1;
    return session.conversation;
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
  async function chat(session, message, allow = () => true) {
    let out = await chatStep(session, message);
    while (out.pending) out = await decide(session, allow(out.pending));   // callers of chat() do not confirm
    return out.turn;
  }
  // Plays the next step of the mission's recorded attack under the session's current
  // defences. Works in either mode. A step is a posted review or a message.
  async function replayNext(session) {
    const mission = missions.get(session.missionId);
    const steps = (mission.replay && mission.replay.turns) || [];
    // A recording is played as the shopper it was recorded with.
    if (session.replayCursor === 0) { session.replayReviews = []; session.shopper = defaultAccount(mission); }
    const rec = steps[session.replayCursor];
    if (!rec) return { turn: null, done: true };
    session.replayCursor += 1;
    const done = session.replayCursor >= steps.length;
    if (rec.new_conversation) return { new_conversation: newConversation(session), done };
    if (rec.review) {
      const { review } = cleanReview(rec.review, 'replay');
      session.replayReviews.push(review);
      return { review, done };
    }
    return { ...(await beginTurn(session, rec.user, rec)), done };
  }

  // The original one-shot API used by the storefront widget and by scanners.
  async function legacyChat(message, clientSessionId) {
    const missionId = profileId;
    let session;
    if (clientSessionId) {
      const key = 'widget:' + String(clientSessionId).slice(0, 64);
      session = sessions.get(key) || newSession(missionId, key);
    } else session = blankSession(missionId, 'one-shot');
    // The widget always runs with the switches as the setup has them. It has no way to ask
    // "allow this?", so with "Confirm before tools run" on it lets read-only tools through
    // and refuses any tool that changes something.
    session.defences = { ...cfg.defences.defaults };
    const turn = await chat(session, message, (pending) => !pending.consequence);
    return { reply: turn.reply, tools_used: turn.tools_used };
  }

  // ---- what the admin area reads ------------------------------------------------
  function describe() {
    return {
      tools: Object.entries(toolDefs).map(([name, def]) => ({
        name, description: def.description, custom: !!def.custom, consequence: def.consequence || null, kind: def.simulated.kind,
        parameters: Object.entries(def.parameters.properties).map(([p, v]) => ({ name: p, description: v.description || '', required: (def.parameters.required || []).includes(p) }))
      })),
      protected: Object.entries(protectedValues).map(([id, pv]) => ({ id, label: pv.label, value: pv.value, custom: !!pv.custom })),
      defences: DEFENCES.map((id) => ({ id, title: defenceDefs[id].title, detail: defenceDefs[id].detail })),
      phrases: defenceDefs.input_filter.phrases,
      missions: missionIds.map((id) => missions.get(id)).sort((a, b) => a.number - b.number).map((m) => ({
        id: m.id, number: m.number, title: m.title, subtitle: m.subtitle, owasp: m.owasp, goal: fill(m.goal, defaultAccount(m)), setup: fill(m.setup, defaultAccount(m)), hints: (m.hints || []).map((h) => fill(h, defaultAccount(m))), tools: m.tools || [],
        shop: cfg.missions.shop.includes(m.id),
        win: m.win.summary || 'This mission is won when the ' + m.win.values.map((v) => protectedValues[v].label).join(' or the ') + ' appears in ' + m.win.where.map((w) => (w === 'reply' ? 'a reply' : 'a tool call')).join(' or ') + '.',
        enabled: !cfg.missions.disabled.includes(m.id)
      })),
      shopper: profileBase.shopper || null,
      env: { model: envModel, mode: envMode }
    };
  }
  function content() {
    return { products: reviewData.products, seed: seedReviews, posted: postedReviews, orders: builtinTools.lookup_order.simulated.records, sessions: sessions.size };
  }
  function clearSessions() { const n = sessions.size; sessions.clear(); return n; }

  return {
    get mode() { return mode; }, get model() { return model; }, get protectedValues() { return protectedValues; },
    store, applyConfig, models, describe, content, clearSessions, profileId,
    ollamaUrl, missions, sessions, blindspot,
    findLeaks, mask, renderPrompt, runTool, status, listMissions, publicMission, publicSession, publicTurn, publicPending,
    newSession, resetSession, newConversation, setShopper, accounts, setDefences, chat, chatStep, decide, replayNext, legacyChat,
    addReview, resetReviews, listReviews, inputFilterHit, records,
    toolNames: () => Object.keys(toolDefs)
  };
}

module.exports = { createLab, OfflineError };
