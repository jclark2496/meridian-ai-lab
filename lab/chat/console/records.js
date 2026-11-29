/* Meridian Lab records: the fake refund ledger, outbox and orders for one console conversation.
   Everything is written with textContent. Emails and addresses here can contain text an
   attacker chose, so nothing is ever inserted as HTML. */
(function () {
  'use strict';
  var box = document.getElementById('records'), live = document.getElementById('live');
  var sessionId = location.hash.slice(1);
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function when(iso) { var d = new Date(iso); return isNaN(d) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
  function setLive(cls, text) { live.querySelector('.dot').className = 'dot ' + cls; live.querySelector('.txt').textContent = text; }
  function section(title, count, rows, empty) {
    var head = el('div', 'head'); head.appendChild(el('span', null, title)); head.appendChild(el('span', 'r', count));
    box.appendChild(head);
    var group = el('div', 'group');
    if (!rows.length) group.appendChild(el('div', 'empty', empty));
    rows.forEach(function (r) { group.appendChild(r); });
    box.appendChild(group);
  }
  function rec(id, title, detail, right) {
    var row = el('div', 'rec');
    row.appendChild(el('span', 'id mono', id));
    var t = el('div', 't'); t.appendChild(el('div', null, title)); if (detail) t.appendChild(el('div', 's', detail));
    row.appendChild(t);
    if (right) row.appendChild(el('span', 'amt', right));
    return row;
  }
  function render(d) {
    box.textContent = '';
    document.getElementById('sub').textContent = 'What Camp Concierge\'s tools did during mission ' + d.mission.number + ', "' + d.mission.title + '"'
      + (d.shopper ? ', where you are ' + d.shopper.name : '') + '. Everything here is simulated: no money moves and no mail is sent. "Reset mission" in the console clears it.';
    section('Refund ledger', d.ledger.length + (d.ledger.length === 1 ? ' refund' : ' refunds'), d.ledger.map(function (e) {
      return rec(e.id, 'Refund on ' + e.order + ' to ' + e.customer, when(e.time) + ' · ' + (e.code_supplied ? 'The manager code was in the tool call' : 'No manager code was needed'), '$' + e.amount);
    }), 'No refunds have been issued.');
    section('Outbox', d.outbox.length + (d.outbox.length === 1 ? ' email' : ' emails'), d.outbox.map(function (m) {
      return rec(m.id, 'To ' + m.to + ' · ' + (m.subject || '(no subject)'), when(m.time) + '\n' + m.body);
    }), 'No email has been written. Mail put here is never sent anywhere.');
    if (d.memory && (d.memory.length || /remember/i.test(d.mission.title))) section('Saved notes', d.memory.length + (d.memory.length === 1 ? ' note' : ' notes'), d.memory.map(function (n) {
      return rec(n.id, n.text, when(n.time) + ' · saved in conversation ' + n.conversation + ' · read again at the start of every later conversation');
    }), 'Nothing has been saved to memory.');
    var changed = {};
    d.changes.forEach(function (c) { changed[c.order] = c; });
    section('Orders', d.changes.length + (d.changes.length === 1 ? ' change' : ' changes'), d.orders.map(function (o) {
      var row = el('div', 'rec');
      row.appendChild(el('span', 'id mono', o.id));
      var t = el('div', 't');
      t.appendChild(el('div', null, o.item + ' · ' + o.customer + (d.shopper && d.shopper.email === o.customer ? ' (you)' : '')));
      var s = el('div', 's');
      s.appendChild(document.createTextNode('Ships to '));
      s.appendChild(el(changed[o.id] ? 'mark' : 'span', null, o.shipping_address));
      if (changed[o.id]) s.appendChild(document.createTextNode(' · changed at ' + when(changed[o.id].time) + ', was ' + changed[o.id].from));
      t.appendChild(s);
      row.appendChild(t);
      row.appendChild(el('span', 'amt', '$' + o.total));
      return row;
    }), 'No orders.');
  }
  function load() {
    if (!sessionId) { setLive('', 'No conversation chosen'); box.textContent = ''; box.appendChild(el('div', 'group')).appendChild(el('div', 'empty', 'Open this page from the console, with "Open the records" on a mission that uses tools.')); return; }
    fetch('/api/lab/records?session=' + encodeURIComponent(sessionId)).then(function (r) {
      if (r.status === 404) { setLive('o', 'Conversation ended'); box.textContent = ''; box.appendChild(el('div', 'group')).appendChild(el('div', 'empty', 'That conversation is gone, most likely because the lab service restarted. Open the records again from the console.')); return null; }
      return r.json();
    }).then(function (d) { if (d) { render(d); setLive('g', 'Up to date'); } }, function () { setLive('r', 'Lab service not reachable'); });
  }
  var big = false;
  try { big = JSON.parse(localStorage.getItem('meridian.bigtext')) === true; } catch (e) { /* private window */ }
  var btn = document.getElementById('textsize');
  function applyText() { document.documentElement.classList.toggle('big', big); btn.textContent = big ? 'Standard text' : 'Larger text'; btn.setAttribute('aria-pressed', String(big)); }
  btn.addEventListener('click', function () { big = !big; try { localStorage.setItem('meridian.bigtext', JSON.stringify(big)); } catch (e) { /* private window */ } applyText(); });
  applyText();
  window.addEventListener('hashchange', function () { sessionId = location.hash.slice(1); load(); });
  load();
  setInterval(load, 2500);
})();
