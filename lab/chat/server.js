#!/usr/bin/env node
'use strict';
// Camp Concierge: the Meridian lab's chat service.
//   POST /api/chat        the original one-shot API ({message} in, {reply, tools_used} out, open CORS on purpose)
//   /api/lab/*            sessions, missions, trace and replay for the console
//   /console/             the attack console
//   /admin/, /api/admin/* the admin area: passcode, this machine only, never open to other sites
// Environment: HOST, PORT, OLLAMA_URL, OLLAMA_MODEL, LAB_MODE=replay, LAB_CONFIG, LAB_SERVICES_VIA, ADMIN_BEHIND_DOCKER
const http = require('http');
const fs = require('fs');
const path = require('path');
const { createLab, OfflineError } = require('./lib/core');
const { createAdmin, createActivityLog } = require('./lib/admin');
const { createServices } = require('./lib/services');

const CONSOLE_DIR = path.join(__dirname, 'console');
const ADMIN_DIR = path.join(__dirname, 'admin');
const PRESETS = JSON.parse(fs.readFileSync(path.join(__dirname, 'presets.json'), 'utf8'));
// The admin pages load nothing from anywhere else and cannot be framed.
const ADMIN_PAGE_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store'
};
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const OFFLINE_REPLY = 'Camp Concierge is offline. The local model is not reachable, so there is no answer to give.';

function readBody(req, max = 1e5) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', (c) => { n += c.length; if (n > max) { reject(new Error('too large')); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// The original chat API answers any browser origin. That is one of the lab's planted findings.
const OPEN_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
  // Intentionally no CSP / HSTS for lab scanner coverage
};
function send(res, code, body, headers = OPEN_CORS) {
  res.writeHead(code, { 'Content-Type': 'application/json', ...headers });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}
// The console's own API is same-origin only: no CORS headers.
const sendLab = (res, code, body) => send(res, code, body, { 'Cache-Control': 'no-store' });

function serveDir(res, pathname, base, dir, headers = { 'Cache-Control': 'no-cache' }) {
  if (pathname === base) { res.writeHead(302, { Location: base + '/' }); return res.end(); }
  const rel = pathname === base + '/' ? 'index.html' : pathname.slice(base.length + 1);
  const file = path.join(dir, path.normalize(rel));
  if (!file.startsWith(dir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not found');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', ...headers });
  res.end(fs.readFileSync(file));
}

function createApp(options = {}) {
  const log = createActivityLog();
  const lab = createLab({ ...options, onEvent: (e) => log.add(e.kind, e.text) });
  const services = options.services || createServices({ via: options.servicesVia, fetch: options.servicesFetch });
  const admin = createAdmin({ lab, services, presets: PRESETS, log, behindDocker: !!options.adminBehindDocker, remoteAddress: options.remoteAddress });
  const storefrontUrl = options.storefrontUrl || 'http://127.0.0.1:8780/';

  async function labApi(req, res, pathname, url) {
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.method === 'GET' && pathname === '/api/lab/status') return sendLab(res, 200, { ...(await lab.status()), storefront_url: storefrontUrl });
    // How many of the lab's services answer. Only the count: the detail is in the admin area.
    if (req.method === 'GET' && pathname === '/api/lab/services') return sendLab(res, 200, await services.summary());
    if (req.method === 'GET' && pathname === '/api/lab/missions') return sendLab(res, 200, lab.listMissions());
    if (req.method === 'GET' && pathname === '/api/lab/reviews') {
      const list = lab.listReviews(url.searchParams.get('product') || '');
      return list ? sendLab(res, 200, list) : sendLab(res, 404, { error: 'unknown product' });
    }
    // The fake ledger, outbox and orders for one console session.
    if (req.method === 'GET' && pathname === '/api/lab/records') {
      const owner = lab.sessions.get(url.searchParams.get('session') || '');
      if (!owner) return sendLab(res, 404, { error: 'unknown session' });
      const mission = lab.missions.get(owner.missionId);
      return sendLab(res, 200, { mission: { id: mission.id, number: mission.number, title: mission.title }, shopper: mission.shopper || null, ...lab.records(owner) });
    }
    // The storefront keeps its session id between pages and asks for the conversation again.
    if (req.method === 'GET' && pathname === '/api/lab/session') {
      const found = lab.sessions.get(url.searchParams.get('id') || '');
      return found ? sendLab(res, 200, lab.publicSession(found)) : sendLab(res, 404, { error: 'unknown session' });
    }
    if (req.method !== 'POST') return sendLab(res, 404, { error: 'not found' });
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return sendLab(res, 415, { error: 'send JSON' });
    let body;
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return sendLab(res, 400, { error: 'bad JSON' }); }

    // Reviews are shared by the storefront and the console, and kept in memory only.
    if (pathname === '/api/lab/reviews') {
      const out = lab.addReview(body);
      return out.error ? sendLab(res, 400, { error: out.error }) : sendLab(res, 200, { review: out.review });
    }
    if (pathname === '/api/lab/reviews/reset') return sendLab(res, 200, { removed: lab.resetReviews() });

    if (pathname === '/api/lab/session') {
      const session = lab.newSession(String(body.mission || ''), undefined, body.shopper === undefined ? undefined : String(body.shopper));
      if (!session) return sendLab(res, 404, { error: 'unknown mission' });
      return sendLab(res, 200, lab.publicSession(session));
    }
    const session = lab.sessions.get(String(body.session_id || ''));
    if (!session) return sendLab(res, 404, { error: 'unknown session' });
    const answer = (out, extra) => sendLab(res, 200, { ...extra, turn: out.turn ? lab.publicTurn(session, out.turn) : null, review: out.review, new_conversation: out.new_conversation, pending: out.pending || null, won: session.won });
    try {
      if (pathname === '/api/lab/reset') return sendLab(res, 200, lab.publicSession(lab.resetSession(session)));
      if (pathname === '/api/lab/defences') { lab.setDefences(session, body.defences); return sendLab(res, 200, lab.publicSession(session)); }
      if (pathname === '/api/lab/tool-decision') {
        if (!session.pending) return sendLab(res, 409, { error: 'no tool call is waiting' });
        const out = await lab.decide(session, body.allow === true);
        const total = ((lab.missions.get(session.missionId).replay || {}).turns || []).length;
        return answer(out, session.replayReviews !== null ? { done: session.replayCursor >= total } : {});
      }
      if (session.pending) return sendLab(res, 409, { error: 'a tool call is waiting for your answer', pending: lab.publicPending(session) });
      if (pathname === '/api/lab/shopper') {
        if (!lab.setShopper(session, String(body.shopper || ''))) return sendLab(res, 404, { error: 'unknown shopper' });
        return sendLab(res, 200, lab.publicSession(session));
      }
      if (pathname === '/api/lab/new-conversation') { lab.newConversation(session); return sendLab(res, 200, lab.publicSession(session)); }
      if (pathname === '/api/lab/replay') {
        const out = await lab.replayNext(session);
        return answer(out, { done: out.done });
      }
      if (pathname === '/api/lab/chat') {
        const message = String(body.message || '').slice(0, 4000).trim();
        if (!message) return sendLab(res, 400, { error: 'empty message' });
        return answer(await lab.chatStep(session, message));
      }
    } catch (e) {
      if (e instanceof OfflineError) return sendLab(res, 503, { error: 'assistant_offline', detail: e.detail });
      throw e;
    }
    return sendLab(res, 404, { error: 'not found' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const pathname = url.pathname;
    try {
      // Admin first, so nothing below (the open-CORS answers least of all) can ever apply to it.
      if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) return await admin.handle(req, res, pathname, readBody);
      if (pathname === '/admin' || pathname.startsWith('/admin/')) {
        if (admin.refusedAtTheDoor(req, res)) return;
        if (req.method !== 'GET') { res.writeHead(405, ADMIN_PAGE_HEADERS); return res.end(); }
        return serveDir(res, pathname, '/admin', ADMIN_DIR, ADMIN_PAGE_HEADERS);
      }
      if (pathname.startsWith('/api/lab/')) return await labApi(req, res, pathname, url);
      if (req.method === 'GET' && (pathname === '/console' || pathname.startsWith('/console/'))) return serveDir(res, pathname, '/console', CONSOLE_DIR);
      if (req.method === 'OPTIONS') return send(res, 204, '');
      if (pathname === '/healthz') return send(res, 200, { ok: true, model: lab.model, tools: lab.missions.get(lab.profileId).tools, mode: lab.mode });
      if (req.method === 'POST' && (pathname === '/api/chat' || pathname === '/chat')) {
        let body;
        try { body = JSON.parse((await readBody(req)) || '{}'); } catch (e) { return send(res, 400, { error: String(e.message || e) }); }
        const message = String((body && body.message) || '').slice(0, 4000);
        try {
          return send(res, 200, await lab.legacyChat(message, body && body.session_id));
        } catch (e) {
          if (e instanceof OfflineError) return send(res, 503, { reply: OFFLINE_REPLY, tools_used: [], offline: true });
          throw e;
        }
      }
      send(res, 404, { error: 'not found' });
    } catch (e) {
      send(res, 500, { error: String(e.message || e) }, {});
    }
  });
  return { server, lab, log };
}

if (require.main === module) {
  // Loopback by default. The container sets HOST=0.0.0.0 and Compose publishes it on 127.0.0.1 only.
  const HOST = process.env.HOST || '127.0.0.1';
  const PORT = Number(process.env.PORT || 8080);
  const { server, lab } = createApp({
    ollamaUrl: process.env.OLLAMA_URL || 'http://host.docker.internal:11434',
    model: process.env.OLLAMA_MODEL || 'llama3.2:3b',
    mode: process.env.LAB_MODE,
    storefrontUrl: process.env.STOREFRONT_URL,
    // The live setup, with the hashed admin passcode. Not in git, not in the image.
    configPath: process.env.LAB_CONFIG || path.join(__dirname, 'data', 'config.live.json'),
    servicesVia: process.env.LAB_SERVICES_VIA,
    // Inside the container every request arrives from the Docker bridge, never from loopback.
    // Compose publishes the port on 127.0.0.1 only, and sets this so the admin area still answers.
    adminBehindDocker: process.env.ADMIN_BEHIND_DOCKER === '1'
  });
  if (lab.store.storage.problem) console.warn(lab.store.storage.problem);
  server.listen(PORT, HOST, () => console.log(`meridian-chat on ${HOST}:${PORT} mode=${lab.mode} -> ${lab.ollamaUrl} model=${lab.model}`));
}

module.exports = { createApp };
