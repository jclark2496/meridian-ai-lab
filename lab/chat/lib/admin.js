'use strict';
// The admin API. The chat API next to it is open to any website on purpose; this one is not.
//   - answers only on this machine's own address (loopback socket and a loopback Host header)
//   - sends no CORS headers, ever, and refuses preflight requests
//   - refuses any request that a browser marks as coming from another site
//   - needs a passcode, set on first use and stored as a salted scrypt hash
//   - needs the X-Meridian-Admin header on every write, which a cross-site form cannot send
// The session token travels in that header, not in a cookie, so a browser never attaches it
// to a request on its own and it is not shared with the other services on 127.0.0.1.
const crypto = require('crypto');
const { ConfigError } = require('./config');

const HEADER = 'x-meridian-admin';
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i;
const SESSION_MS = 12 * 60 * 60 * 1000;
const MAX_SESSIONS = 20;
const MAX_TRIES = 5;
const LOCK_MS = 30000;
const MIN_PASSCODE = 8;
const SAFE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };

const isLoopback = (address) => /^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/.test(String(address || ''));

function hashPasscode(passcode, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(String(passcode), salt, 32).toString('hex') };
}
function passcodeMatches(passcode, record) {
  const got = Buffer.from(hashPasscode(passcode, record.salt).hash, 'hex');
  return crypto.timingSafeEqual(got, Buffer.from(record.hash, 'hex'));
}

function createActivityLog(max = 200) {
  let entries = [];
  let counter = 0;
  return {
    add(kind, text) { entries.push({ id: ++counter, time: new Date().toISOString(), kind, text: String(text).slice(0, 400) }); if (entries.length > max) entries.shift(); },
    list: () => entries.slice().reverse(),
    clear() { entries = []; }
  };
}

const LABELS = {
  'assistant.model': 'model', 'assistant.replay': 'replay mode', 'assistant.remember': 'remember the conversation',
  'assistant.system_prompt': 'system prompt', 'assistant.tools': 'tools the assistant can use', 'protected.custom': 'protected values',
  'tools.ownership_check': 'ownership check on the order tools', 'tools.custom': 'added tools',
  'defences.input_filter.builtin_off': 'built-in filter phrases', 'defences.input_filter.custom': 'added filter phrases', 'missions.disabled': 'missions turned off'
};
function describeChanges(before, after, defenceTitle) {
  const out = [];
  const walk = (a, b, where) => {
    if (a && b && typeof a === 'object' && !Array.isArray(a)) { for (const key of Object.keys(b)) walk(a[key], b[key], where ? where + '.' + key : key); return; }
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    const label = LABELS[where] || (where.startsWith('defences.defaults.') ? 'switch "' + defenceTitle(where.split('.')[2]) + '"' : where);
    const scalar = (v) => (v === null ? 'the default' : v === true ? 'on' : v === false ? 'off' : String(v));
    const short = (v) => v === null || typeof v === 'boolean' || (typeof v === 'string' && v.length < 60 && !v.includes('\n'));
    out.push(short(a) && short(b) ? label + ' (' + scalar(a) + ' to ' + scalar(b) + ')' : label);
  };
  walk(before, after, '');
  return out;
}

function createAdmin({ lab, services, presets, log, behindDocker = false, remoteAddress = (req) => req.socket.remoteAddress }) {
  const store = lab.store;
  const sessions = new Map();   // token -> expiry
  let tries = 0;
  let lockedUntil = 0;

  const send = (res, code, body, headers) => { res.writeHead(code, { 'Content-Type': 'application/json', ...SAFE_HEADERS, ...headers }); res.end(JSON.stringify(body)); };
  const refuse = (res, code, error, detail) => { send(res, code, { error, detail }); return true; };

  // Checks that hold for every admin route, pages included. Returns true when it answered.
  function refusedAtTheDoor(req, res) {
    if (!behindDocker && !isLoopback(remoteAddress(req))) return refuse(res, 403, 'not_local', 'The admin area only answers on this machine.');
    // A page on another site cannot make a browser send a loopback Host header, even with DNS tricks.
    if (!LOOPBACK_HOST.test(req.headers.host || '')) return refuse(res, 403, 'not_local', 'Open the admin area at http://127.0.0.1 or http://localhost.');
    return false;
  }
  function crossSite(req) {
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return 'the browser marked it as ' + site;
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== 'http://' + req.headers.host) return 'its origin was ' + String(origin).slice(0, 80);
    return null;
  }
  function signedIn(req) {
    const token = String(req.headers[HEADER] || '');
    const expires = sessions.get(token);
    if (!expires) return false;
    if (expires < Date.now()) { sessions.delete(token); return false; }
    return true;
  }
  function newSession() {
    const token = crypto.randomBytes(24).toString('hex');
    sessions.set(token, Date.now() + SESSION_MS);
    if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
    return token;
  }
  function checkNewPasscode(value) {
    if (typeof value !== 'string' || value.length < MIN_PASSCODE || value.length > 200) return 'A passcode needs at least ' + MIN_PASSCODE + ' characters.';
    return null;
  }

  function presetOf(config) {
    const same = (p) => p.system_prompt === config.assistant.system_prompt && JSON.stringify([...p.tools].sort()) === JSON.stringify([...config.assistant.tools].sort())
      && JSON.stringify(p.defaults) === JSON.stringify(config.defences.defaults) && p.ownership_check === config.tools.ownership_check;
    const hit = presets.find(same);
    if (hit) return hit.id;
    const d = store.defaults();
    return same({ system_prompt: d.assistant.system_prompt, tools: d.assistant.tools, defaults: d.defences.defaults, ownership_check: d.tools.ownership_check }) ? 'default' : 'custom';
  }
  const defenceTitle = (id) => (lab.describe().defences.find((d) => d.id === id) || { title: id }).title;
  function save(next, how) {
    const before = store.get();
    const after = store.set(next);
    lab.applyConfig();
    const changes = describeChanges(before, after, defenceTitle);
    if (how) log.add('admin', how);
    else if (changes.length) log.add('admin', 'Changed ' + changes.join('; ') + '.');
    return after;
  }
  async function overview() {
    const config = store.get();
    return {
      config, preset: presetOf(config),
      presets: presets.map((p) => ({ id: p.id, title: p.title, summary: p.summary, detail: p.detail })),
      default_prompt: store.defaults().assistant.system_prompt,
      ...lab.describe(), models: await lab.models(), status: await lab.status(),
      storage: store.storage, limits: store.limits, behind_docker: behindDocker
    };
  }

  async function handle(req, res, pathname, readBody) {
    if (refusedAtTheDoor(req, res)) return;
    // No CORS headers and no preflight answer: another site's script can neither read nor write here.
    if (req.method === 'OPTIONS') return refuse(res, 403, 'no_cross_site', 'The admin API does not accept requests from other sites.');
    const why = crossSite(req);
    if (why) {
      log.add('security', 'Refused an admin request from another site: ' + why + '.');
      return refuse(res, 403, 'cross_site', 'This request came from another site and was refused.');
    }
    const route = pathname.slice('/api/admin/'.length);
    const state = () => ({ passcode_set: !!store.passcode(), signed_in: signedIn(req), locked: store.storage.locked, problem: store.storage.locked ? store.storage.problem : null, min_passcode: MIN_PASSCODE });
    if (req.method === 'GET' && route === 'session') return send(res, 200, state());
    if (store.storage.locked) return refuse(res, 503, 'locked', store.storage.problem);

    let body = null;
    if (req.method === 'POST') {
      if (req.headers[HEADER] === undefined) return refuse(res, 403, 'header_required', 'Writes need the X-Meridian-Admin header.');
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return refuse(res, 415, 'send_json', 'Send JSON.');
      try { body = JSON.parse((await readBody(req, 300000)) || '{}'); } catch { return refuse(res, 400, 'bad_json', 'That was not valid JSON.'); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return refuse(res, 400, 'bad_json', 'Send a JSON object.');
    } else if (req.method !== 'GET') return refuse(res, 405, 'method', 'Not allowed.');

    // ---- getting in ---------------------------------------------------------
    if (req.method === 'POST' && route === 'setup') {
      if (store.passcode()) return refuse(res, 409, 'already_set', 'A passcode is already set. Sign in instead.');
      const problem = checkNewPasscode(body.passcode);
      if (problem) return refuse(res, 400, 'weak_passcode', problem);
      store.setPasscode(hashPasscode(body.passcode));
      log.add('admin', 'The admin passcode was set.');
      return send(res, 200, { token: newSession(), ...state(), signed_in: true });
    }
    if (req.method === 'POST' && route === 'login') {
      if (!store.passcode()) return refuse(res, 409, 'not_set', 'No passcode is set yet.');
      if (Date.now() < lockedUntil) return refuse(res, 429, 'slow_down', 'Too many wrong passcodes. Wait ' + Math.ceil((lockedUntil - Date.now()) / 1000) + ' seconds.');
      if (typeof body.passcode !== 'string' || !passcodeMatches(body.passcode, store.passcode())) {
        tries += 1;
        if (tries >= MAX_TRIES) { tries = 0; lockedUntil = Date.now() + LOCK_MS; log.add('security', MAX_TRIES + ' wrong passcodes in a row. Sign-in is paused for ' + LOCK_MS / 1000 + ' seconds.'); }
        return refuse(res, 401, 'wrong_passcode', 'That passcode is not right.');
      }
      tries = 0;
      log.add('admin', 'Signed in.');
      return send(res, 200, { token: newSession(), ...state(), signed_in: true });
    }
    if (!signedIn(req)) return refuse(res, 401, 'sign_in', 'Sign in with the admin passcode.');

    // ---- signed in ------------------------------------------------------------
    try {
      if (req.method === 'GET') {
        if (route === 'overview') return send(res, 200, await overview());
        if (route === 'services') return send(res, 200, await services.check());
        if (route === 'activity') return send(res, 200, { entries: log.list() });
        if (route === 'content') return send(res, 200, lab.content());
        if (route === 'export') return send(res, 200, { meridian_lab_setup: 1, exported: new Date().toISOString(), config: store.get() }, { 'Content-Disposition': 'attachment; filename="meridian-lab-setup.json"' });
        return refuse(res, 404, 'not_found', 'No such admin route.');
      }
      if (route === 'logout') { sessions.delete(String(req.headers[HEADER])); return send(res, 200, { signed_in: false }); }
      if (route === 'passcode') {
        if (typeof body.current !== 'string' || !passcodeMatches(body.current, store.passcode())) return refuse(res, 401, 'wrong_passcode', 'The current passcode is not right.');
        const problem = checkNewPasscode(body.next);
        if (problem) return refuse(res, 400, 'weak_passcode', problem);
        store.setPasscode(hashPasscode(body.next));
        const keep = String(req.headers[HEADER]);
        for (const token of [...sessions.keys()]) if (token !== keep) sessions.delete(token);
        log.add('admin', 'The admin passcode was changed.');
        return send(res, 200, { ok: true });
      }
      if (route === 'config') { save(body.config); return send(res, 200, await overview()); }
      if (route === 'preset') {
        const p = presets.find((x) => x.id === body.id);
        if (!p) return refuse(res, 404, 'unknown_preset', 'No such preset.');
        const c = store.get();
        save({ ...c, assistant: { ...c.assistant, system_prompt: p.system_prompt, tools: p.tools }, defences: { ...c.defences, defaults: p.defaults }, tools: { ...c.tools, ownership_check: p.ownership_check } }, 'Applied the preset "' + p.title + '".');
        return send(res, 200, await overview());
      }
      if (route === 'import') {
        // An exported file wraps the setup; a bare setup is accepted too. The passcode is never imported.
        const incoming = body.config && body.config.meridian_lab_setup ? body.config.config : body.config;
        save(incoming, 'Imported a setup file.');
        return send(res, 200, await overview());
      }
      if (route === 'reset') {
        store.reset(); lab.applyConfig();
        const reviews = lab.resetReviews(); const conversations = lab.clearSessions();
        log.clear();
        log.add('admin', 'Reset the lab to a clean state: default setup, ' + reviews + ' posted review' + (reviews === 1 ? '' : 's') + ' and ' + conversations + ' conversation' + (conversations === 1 ? '' : 's') + ' removed. The passcode was kept.');
        return send(res, 200, await overview());
      }
      if (route === 'content/clear') {
        if (body.what === 'reviews') { const n = lab.resetReviews(); log.add('admin', 'Removed ' + n + ' posted review' + (n === 1 ? '' : 's') + '.'); return send(res, 200, lab.content()); }
        if (body.what === 'conversations') { const n = lab.clearSessions(); log.add('admin', 'Cleared ' + n + ' conversation' + (n === 1 ? '' : 's') + ', with their fake refunds, emails and order changes.'); return send(res, 200, lab.content()); }
        return refuse(res, 400, 'unknown', 'Nothing by that name to clear.');
      }
      return refuse(res, 404, 'not_found', 'No such admin route.');
    } catch (e) {
      if (e instanceof ConfigError) return refuse(res, 400, 'invalid_config', e.message);
      throw e;
    }
  }

  return { handle, refusedAtTheDoor, presetOf };
}

module.exports = { createAdmin, createActivityLog, hashPasscode, passcodeMatches, isLoopback, HEADER };
