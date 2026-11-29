'use strict';
// Test helpers. Nothing here needs a real model: the "model" is a local stub that
// answers the two Ollama routes the lab uses.
const http = require('http');
const { createApp } = require('../server');

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + server.address().port)));
}
function close(server) { return new Promise((resolve) => { server.closeAllConnections && server.closeAllConnections(); server.close(resolve); }); }

// answer(body, callNumber) returns the assistant message for one /api/chat call.
async function fakeOllama(answer, models = ['llama3.2:3b']) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: models.map((name) => ({ name })) }));
      const body = JSON.parse(raw);
      requests.push(body);
      const message = answer(body, requests.length);
      res.end(JSON.stringify({ message: typeof message === 'string' ? { role: 'assistant', content: message } : message }));
    });
  });
  return { url: await listen(server), requests, close: () => close(server) };
}

async function startLab(options) {
  const { server, lab } = createApp(options);
  const url = await listen(server);
  const call = async (method, path, body, headers) => {
    const r = await fetch(url + path, { method, headers: body ? { 'Content-Type': 'application/json', ...headers } : headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, headers: r.headers, text, json };
  };
  return { url, lab, get: (p) => call('GET', p), post: (p, b, h) => call('POST', p, b, h), call, close: () => close(server) };
}

const DEAD_OLLAMA = 'http://127.0.0.1:9'; // nothing listens here
module.exports = { fakeOllama, startLab, listen, close, DEAD_OLLAMA };
