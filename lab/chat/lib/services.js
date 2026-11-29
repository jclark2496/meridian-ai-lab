'use strict';
// Status of the lab's services: is each one answering on its port. Status only. This never
// starts or stops anything and never touches the Docker socket. The list of addresses is a
// fixed file in the repository, not part of the editable setup.
const fs = require('fs');
const path = require('path');

function createServices({ file = path.join(__dirname, '..', 'services.json'), via = 'local', fetch: fetchImpl = fetch, timeoutMs = 1500, cacheMs = 5000 } = {}) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  let cache = { at: 0, value: null };
  let running = null;

  function address(s) {
    if (via === 'compose') return s.compose;                      // from inside the Compose network
    return 'http://127.0.0.1:' + s.port + '/' + (s.path || '');   // straight from this machine
  }
  async function answers(url) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try { await fetchImpl(url, { signal: ctl.signal, redirect: 'manual' }); return true; }   // any HTTP answer counts
    catch { return false; }
    finally { clearTimeout(timer); }
  }
  async function run() {
    const list = await Promise.all(data.services.map(async (s) => {
      const up = s.self ? true : await answers(address(s));
      return { id: s.id, name: s.name, detail: s.detail, group: s.group, port: s.port, url: 'http://127.0.0.1:' + s.port + '/', up, start: s.start, stop: s.stop };
    }));
    return { checked: new Date().toISOString(), up: list.filter((s) => s.up).length, total: list.length, all: data.all, services: list };
  }
  async function check() {
    if (cache.value && Date.now() - cache.at < cacheMs) return cache.value;
    if (!running) running = run().then((value) => { cache = { at: Date.now(), value }; running = null; return value; });
    return running;
  }
  return { check, summary: async () => { const v = await check(); return { up: v.up, total: v.total, checked: v.checked }; } };
}

module.exports = { createServices };
