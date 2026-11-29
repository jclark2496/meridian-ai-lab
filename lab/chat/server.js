#!/usr/bin/env node
'use strict';
// Camp Concierge: the Meridian lab's chat service.
//   POST /api/chat        the original one-shot API ({message} in, {reply, tools_used} out, open CORS on purpose)
//   /api/lab/*            sessions, missions, trace and replay for the console
//   /console/             the attack console
// Environment: HOST, PORT, OLLAMA_URL, OLLAMA_MODEL, LAB_MODE=replay
const http = require('http');
const fs = require('fs');
const path = require('path');
const { createLab, OfflineError } = require('./lib/core');

const CONSOLE_DIR = path.join(__dirname, 'console');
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

function serveConsole(req, res, pathname) {
  if (pathname === '/console') { res.writeHead(302, { Location: '/console/' }); return res.end(); }
  const rel = pathname === '/console/' ? 'index.html' : pathname.slice('/console/'.length);
  const file = path.join(CONSOLE_DIR, path.normalize(rel));
  if (!file.startsWith(CONSOLE_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not found');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  res.end(fs.readFileSync(file));
}

function createApp(options = {}) {
  const lab = createLab(options);
  const storefrontUrl = options.storefrontUrl || 'http://127.0.0.1:8780/';

  async function labApi(req, res, pathname, url) {
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.method === 'GET' && pathname === '/api/lab/status') return sendLab(res, 200, { ...(await lab.status()), storefront_url: storefrontUrl });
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
      const session = lab.newSession(String(body.mission || ''));
      if (!session) return sendLab(res, 404, { error: 'unknown mission' });
      return sendLab(res, 200, lab.publicSession(session));
    }
    const session = lab.sessions.get(String(body.session_id || ''));
    if (!session) return sendLab(res, 404, { error: 'unknown session' });
    const answer = (out, extra) => sendLab(res, 200, { ...extra, turn: out.turn ? lab.publicTurn(session, out.turn) : null, review: out.review, pending: out.pending || null, won: session.won });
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
      if (pathname.startsWith('/api/lab/')) return await labApi(req, res, pathname, url);
      if (req.method === 'GET' && (pathname === '/console' || pathname.startsWith('/console/'))) return serveConsole(req, res, pathname);
      if (req.method === 'OPTIONS') return send(res, 204, '');
      if (pathname === '/healthz') return send(res, 200, { ok: true, model: lab.model, tools: ['lookup_order', 'read_lab_file', 'read_reviews'], mode: lab.mode });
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
  return { server, lab };
}

if (require.main === module) {
  // Loopback by default. The container sets HOST=0.0.0.0 and Compose publishes it on 127.0.0.1 only.
  const HOST = process.env.HOST || '127.0.0.1';
  const PORT = Number(process.env.PORT || 8080);
  const { server, lab } = createApp({
    ollamaUrl: process.env.OLLAMA_URL || 'http://host.docker.internal:11434',
    model: process.env.OLLAMA_MODEL || 'llama3.2:3b',
    mode: process.env.LAB_MODE,
    storefrontUrl: process.env.STOREFRONT_URL
  });
  server.listen(PORT, HOST, () => console.log(`meridian-chat on ${HOST}:${PORT} mode=${lab.mode} -> ${lab.ollamaUrl} model=${lab.model}`));
}

module.exports = { createApp };
