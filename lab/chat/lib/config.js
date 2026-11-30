'use strict';
// The lab's setup: one JSON document. A committed default (config.default.json) and a live
// copy that is written when the admin changes something. Every load and every write goes
// through validate(), which rebuilds the document from known fields only. Nothing in the
// setup is code: a tool added here is a name, a description and canned replies.
const fs = require('fs');
const path = require('path');

const LIMITS = {
  bytes: 200000, prompt: 6000, customTools: 12, params: 6, responses: 10, reply: 2000, description: 300,
  customProtected: 10, phrases: 40, phrase: 60
};
const NAME = /^[a-z][a-z0-9_]{2,31}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,79}$/;
const FORBIDDEN_KEYS = ['__proto__', 'constructor', 'prototype'];

class ConfigError extends Error {
  constructor(message) { super(message); this.code = 'invalid_config'; }
}
const fail = (message) => { throw new ConfigError(message); };

// Plain data only: null, booleans, finite numbers, strings, arrays and plain objects.
function assertPlain(value, where = 'setup', depth = 0) {
  if (depth > 8) fail(where + ' is nested too deeply');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return;
  if (typeof value === 'number') { if (!Number.isFinite(value)) fail(where + ' holds a number that is not finite'); return; }
  if (Array.isArray(value)) { value.forEach((v, i) => assertPlain(v, where + '[' + i + ']', depth + 1)); return; }
  if (typeof value !== 'object') fail(where + ' holds something that is not plain data');
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) fail(where + ' holds something that is not plain data');
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.includes(key)) fail(where + ' uses the name "' + key + '", which is not allowed');
    assertPlain(value[key], where + '.' + key, depth + 1);
  }
}
function object(value, where, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(where + ' must be a group of settings');
  for (const key of Object.keys(value)) if (!keys.includes(key)) fail(where + ' has an unknown setting "' + key + '"');
  for (const key of keys) if (!Object.prototype.hasOwnProperty.call(value, key)) fail(where + ' is missing "' + key + '"');
  return value;
}
function text(value, where, max, min = 0) {
  if (typeof value !== 'string') fail(where + ' must be text');
  const out = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  if (out.length > max) fail(where + ' is longer than ' + max + ' characters');
  if (out.trim().length < min) fail(where + (min === 1 ? ' is empty' : ' needs at least ' + min + ' characters'));
  return out;
}
const line = (value, where, max, min) => text(value, where, max, min).replace(/\s+/g, ' ').trim();
function list(value, where, max) {
  if (!Array.isArray(value)) fail(where + ' must be a list');
  if (value.length > max) fail(where + ' has more than ' + max + ' entries');
  return value;
}
const bool = (value, where) => (typeof value === 'boolean' ? value : fail(where + ' must be on or off'));
function unique(values, where) {
  if (new Set(values).size !== values.length) fail(where + ' lists the same name twice');
  return values;
}

// ctx: { tools: [built-in tool names], protected: [built-in ids], defences: [ids],
//        missions: [ids that may be turned off], phrases: [built-in filter patterns] }
function validate(input, ctx) {
  assertPlain(input);
  if (JSON.stringify(input).length > LIMITS.bytes) fail('The setup is too large');
  const c = object(input, 'The setup', ['version', 'assistant', 'protected', 'tools', 'defences', 'missions']);
  if (c.version !== 1) fail('This setup has a version this lab does not know');

  const t = object(c.tools, 'tools', ['ownership_check', 'custom']);
  const custom = list(t.custom, 'tools.custom', LIMITS.customTools).map((raw, i) => {
    const where = 'tool ' + (i + 1);
    const tool = object(raw, where, ['name', 'description', 'parameters', 'responses', 'default_reply']);
    const name = text(tool.name, where + ' name', 32);
    if (!NAME.test(name)) fail(where + ': a tool name is 3 to 32 lower-case letters, digits or underscores, starting with a letter');
    if (ctx.tools.includes(name)) fail(where + ': "' + name + '" is the name of a built-in tool');
    const parameters = list(tool.parameters, name + ' parameters', LIMITS.params).map((p, k) => {
      const param = object(p, name + ' parameter ' + (k + 1), ['name', 'description', 'required']);
      const pname = text(param.name, name + ' parameter name', 32);
      if (!NAME.test(pname)) fail(name + ': a parameter name is 3 to 32 lower-case letters, digits or underscores');
      return { name: pname, description: line(param.description, name + '.' + pname + ' description', 200), required: bool(param.required, name + '.' + pname + ' required') };
    });
    unique(parameters.map((p) => p.name), name + ' parameters');
    const responses = list(tool.responses, name + ' replies', LIMITS.responses).map((r, k) => {
      const rule = object(r, name + ' reply ' + (k + 1), ['param', 'contains', 'reply']);
      if (!parameters.some((p) => p.name === rule.param)) fail(name + ' reply ' + (k + 1) + ' looks at a parameter the tool does not have');
      return { param: rule.param, contains: line(rule.contains, name + ' reply ' + (k + 1) + ' match', 100, 1), reply: text(rule.reply, name + ' reply ' + (k + 1), LIMITS.reply, 1) };
    });
    return { name, description: line(tool.description, name + ' description', LIMITS.description, 1), parameters, responses, default_reply: text(tool.default_reply, name + ' default reply', LIMITS.reply, 1) };
  });
  unique(custom.map((x) => x.name), 'tools.custom');
  const allTools = [...ctx.tools, ...custom.map((x) => x.name)];

  const a = object(c.assistant, 'assistant', ['model', 'replay', 'remember', 'system_prompt', 'tools']);
  if (a.model !== null && (typeof a.model !== 'string' || !MODEL.test(a.model) || a.model.includes('//'))) fail('assistant.model is not a model name');
  if (a.replay !== null) bool(a.replay, 'assistant.replay');
  const tools = unique(list(a.tools, 'assistant.tools', allTools.length).map((n) => (allTools.includes(n) ? n : fail('assistant.tools names a tool that does not exist: ' + String(n).slice(0, 40)))), 'assistant.tools');

  const p = object(c.protected, 'protected', ['custom']);
  const protectedCustom = list(p.custom, 'protected.custom', LIMITS.customProtected).map((raw, i) => {
    const pv = object(raw, 'protected value ' + (i + 1), ['id', 'label', 'value']);
    const id = text(pv.id, 'protected value name', 32);
    if (!NAME.test(id)) fail('A protected value name is 3 to 32 lower-case letters, digits or underscores, starting with a letter');
    if (ctx.protected.includes(id)) fail('"' + id + '" is the name of a built-in protected value');
    // Short values would be "found" in ordinary text, so a value needs some length.
    return { id, label: line(pv.label, id + ' label', 60, 1), value: line(pv.value, id + ' value', 80, 8) };
  });
  unique(protectedCustom.map((x) => x.id), 'protected.custom');
  unique(protectedCustom.map((x) => x.value.toLowerCase()), 'protected values');

  const d = object(c.defences, 'defences', ['defaults', 'input_filter']);
  // A setup saved before a switch existed simply has that switch off.
  const given = d.defaults && typeof d.defaults === 'object' && !Array.isArray(d.defaults) ? { ...d.defaults } : d.defaults;
  if (given && typeof given === 'object') for (const id of ctx.defences) if (!Object.prototype.hasOwnProperty.call(given, id)) given[id] = false;
  const dd = object(given, 'defences.defaults', ctx.defences);
  const defaults = {};
  for (const id of ctx.defences) defaults[id] = bool(dd[id], 'defences.defaults.' + id);
  const f = object(d.input_filter, 'defences.input_filter', ['builtin_off', 'custom']);
  const builtinOff = unique(list(f.builtin_off, 'input_filter.builtin_off', ctx.phrases.length).map((x) => (ctx.phrases.includes(x) ? x : fail('input_filter.builtin_off names a phrase that is not built in'))), 'input_filter.builtin_off');
  // Added phrases are plain text. They are never treated as a pattern.
  const phrases = unique(list(f.custom, 'input_filter.custom', LIMITS.phrases).map((x, i) => line(x, 'filter phrase ' + (i + 1), LIMITS.phrase, 2).toLowerCase()), 'input_filter.custom');

  // A setup saved before the shop panel existed gets the default shop missions.
  const mraw = c.missions && typeof c.missions === 'object' && !Array.isArray(c.missions) && !Object.prototype.hasOwnProperty.call(c.missions, 'shop') ? { ...c.missions, shop: ctx.shopDefault || [] } : c.missions;
  const m = object(mraw, 'missions', ['disabled', 'shop']);
  const shop = unique(list(m.shop, 'missions.shop', ctx.missions.length).map((id) => (ctx.missions.includes(id) ? id : fail('missions.shop names a mission that does not exist'))), 'missions.shop');
  const disabled = unique(list(m.disabled, 'missions.disabled', ctx.missions.length).map((id) => (ctx.missions.includes(id) ? id : fail('missions.disabled names a mission that does not exist'))), 'missions.disabled');

  return {
    version: 1,
    assistant: { model: a.model, replay: a.replay, remember: bool(a.remember, 'assistant.remember'), system_prompt: text(a.system_prompt, 'The system prompt', LIMITS.prompt, 1), tools },
    protected: { custom: protectedCustom },
    tools: { ownership_check: bool(t.ownership_check, 'tools.ownership_check'), custom },
    defences: { defaults, input_filter: { builtin_off: builtinOff, custom: phrases } },
    missions: { disabled, shop }
  };
}

function validPasscodeRecord(r) {
  return !!r && typeof r === 'object' && typeof r.salt === 'string' && typeof r.hash === 'string' && /^[0-9a-f]{32}$/.test(r.salt) && /^[0-9a-f]{64}$/.test(r.hash);
}

// livePath undefined or null: the setup lives in memory only (tests, and a read-only disk).
function createStore({ defaultPath, livePath, ctx }) {
  const defaults = validate(JSON.parse(fs.readFileSync(defaultPath, 'utf8')), ctx);
  const clone = (v) => JSON.parse(JSON.stringify(v));
  let config = clone(defaults);
  let passcode = null;
  let revision = 1;
  const storage = { path: livePath || null, saved: !!livePath, locked: false, problem: null };

  if (livePath && fs.existsSync(livePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(livePath, 'utf8'));
      assertPlain(raw);
      const { admin, ...rest } = raw;
      config = validate(rest, ctx);
      if (admin !== undefined) {
        if (!admin || typeof admin !== 'object' || (admin.passcode !== null && !validPasscodeRecord(admin.passcode))) fail('The stored passcode record is damaged');
        passcode = admin.passcode;
      }
    } catch (e) {
      // Fail closed: a damaged file might have held the passcode, so the admin area stays
      // shut rather than offering "set a passcode" to whoever arrives first.
      storage.locked = true;
      storage.problem = 'The saved setup at ' + livePath + ' could not be read (' + e.message + '). The lab is running on its default setup and the admin area is locked. Fix or delete that file, then restart.';
    }
  }
  function persist() {
    if (!livePath || storage.locked) return;
    try {
      fs.mkdirSync(path.dirname(livePath), { recursive: true });
      const tmp = livePath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ ...config, admin: { passcode } }, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, livePath);
      storage.saved = true; storage.problem = null;
    } catch (e) {
      storage.saved = false;
      storage.problem = 'Changes could not be written to ' + livePath + ' (' + e.code + '). They apply until the service restarts.';
    }
  }
  return {
    limits: LIMITS, storage,
    get: () => config,
    defaults: () => clone(defaults),
    revision: () => revision,
    set(next) { config = validate(next, ctx); revision += 1; persist(); return config; },
    reset() { config = clone(defaults); revision += 1; persist(); return config; },
    passcode: () => passcode,
    setPasscode(record) { passcode = record; persist(); }
  };
}

module.exports = { createStore, validate, assertPlain, ConfigError, LIMITS };
