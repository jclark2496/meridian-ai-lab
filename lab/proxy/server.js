#!/usr/bin/env node
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const ROOT = process.env.SITE_ROOT || path.join(__dirname, '../../site');
const PORT = Number(process.env.PORT || 8780);
const HOST = process.env.HOST || '127.0.0.1';
const CHAT = process.env.CHAT_URL || 'http://127.0.0.1:8781';
const ADMIN = (process.env.ADMIN_URL || 'http://127.0.0.1:8781').replace(/\/$/, '');   // where a browser reaches the chat service
const MIME = { '.html':'text/html; charset=utf-8', '.js':'application/javascript', '.css':'text/css', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.png':'image/png', '.svg':'image/svg+xml', '.json':'application/json', '.map':'application/json', '.env':'text/plain', '.txt':'text/plain', '.woff2':'font/woff2' };
function send(res, code, body, headers = {}) {
  res.writeHead(code, headers); res.end(body);
}
function serveStatic(req, res) {
  let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(path.resolve(ROOT) + path.sep) && file !== path.resolve(ROOT)) return send(res, 403, 'forbidden');
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'not found');
  const ext = path.extname(file).toLowerCase();
  send(res, 200, fs.readFileSync(file), { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
}
// Forwards a request to the chat service. upstreamPath is fixed by the caller, never taken from a Host header.
async function forward(req, res, upstreamPath, method) {
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const hasBody = method !== 'GET' && method !== 'HEAD';
  try {
    const r = await fetch(CHAT + upstreamPath, { method, headers: hasBody ? { 'Content-Type': req.headers['content-type'] || 'application/json' } : {}, body: hasBody ? body : undefined, redirect: 'manual' });
    const out = Buffer.from(await r.arrayBuffer());
    const headers = { 'Content-Type': r.headers.get('content-type') || 'application/json' };
    if (r.headers.get('location')) headers.Location = r.headers.get('location');
    if (r.headers.get('cache-control')) headers['Cache-Control'] = r.headers.get('cache-control');
    send(res, r.status, out, headers);
  } catch (e) { send(res, 502, JSON.stringify({ error: 'chat upstream: ' + e.message }), { 'Content-Type': 'application/json' }); }
}
const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS' && req.url.startsWith('/api/chat')) {
    return send(res, 204, '', { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' });
  }
  if (req.url === '/healthz') return send(res, 200, '{"ok":true}', { 'Content-Type': 'application/json' });
  if (req.url.startsWith('/api/chat') && (req.method === 'POST' || req.method === 'GET')) return forward(req, res, '/api/chat', 'POST');
  // The admin area is never served through this address. The storefront shares it, and the
  // storefront is the deliberately weak part of the lab. Send people to the chat service itself.
  const adminPath = new URL(req.url, 'http://x').pathname;
  if (adminPath === '/api/admin' || adminPath.startsWith('/api/admin/')) return send(res, 404, JSON.stringify({ error: 'The admin API is not available on this address.' }), { 'Content-Type': 'application/json' });
  if (adminPath === '/admin' || adminPath.startsWith('/admin/')) return req.method === 'GET' ? send(res, 302, '', { Location: ADMIN + '/admin/' }) : send(res, 404, 'not found');
  // The lab console and its API live in the chat service; pass them through so one address serves everything.
  const target = new URL(req.url, 'http://x');
  const pathname = target.pathname;
  if ((pathname.startsWith('/api/lab/') || pathname === '/console' || pathname.startsWith('/console/')) && (req.method === 'POST' || req.method === 'GET')) {
    return forward(req, res, pathname + target.search, req.method);
  }
  serveStatic(req, res);
});
if (require.main === module) server.listen(PORT, HOST, () => console.log(`meridian-proxy ${HOST}:${PORT} root=${ROOT} chat=${CHAT}`));
module.exports = { server };
