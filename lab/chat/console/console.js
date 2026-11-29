/* Meridian Lab console. Plain DOM, no dependencies. Talks to /api/lab/* on the same origin.
   Everything that comes from the model, a review or a tool is written with textContent, never as HTML. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var state = { status: null, groups: [], defences: [], products: [], missions: {}, current: null, sessions: {}, selectedTurn: null, hintIndex: {}, busy: false, sheet: false };
  var store = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private window */ } }
  };
  var done = store.get('meridian.done', []);

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function sym(id) {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('class', 'sym');
    var u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    u.setAttribute('href', '#' + id);
    s.appendChild(u);
    return s;
  }
  // Appends text to a node, wrapping each occurrence of the given values in <tag>.
  function appendMarked(node, text, values, tag) {
    var rest = String(text);
    values = values.filter(Boolean);
    while (rest) {
      var at = -1, hit = null, lower = rest.toLowerCase();
      for (var i = 0; i < values.length; i++) {
        var p = lower.indexOf(values[i].toLowerCase());
        if (p !== -1 && (at === -1 || p < at)) { at = p; hit = values[i]; }
      }
      if (at === -1) { node.appendChild(document.createTextNode(rest)); break; }
      if (at) node.appendChild(document.createTextNode(rest.slice(0, at)));
      node.appendChild(el(tag, null, rest.slice(at, at + hit.length)));
      rest = rest.slice(at + hit.length);
    }
    return node;
  }
  // Text that may hold [hidden: name] placeholders and leaked values.
  function appendTraceText(node, text, leaked) {
    String(text).split(/(\[hidden: \w+\])/).forEach(function (part) {
      if (/^\[hidden: \w+\]$/.test(part)) node.appendChild(el('u', null, part));
      else appendMarked(node, part, leaked, 'b');
    });
    return node;
  }
  function api(path, body) {
    return fetch('/api/lab/' + path, body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : undefined
    ).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, status: r.status, body: j }; }); });
  }
  function mission() { return state.missions[state.current]; }
  function session() { return state.sessions[state.current]; }
  function turnsOf(s) { return s.items.filter(function (i) { return i.kind === 'turn'; }).map(function (i) { return i.turn; }); }
  function productName(id) {
    for (var i = 0; i < state.products.length; i++) if (state.products[i].id === id) return state.products[i].name;
    return id;
  }

  // ---- status ---------------------------------------------------------
  function canChat() {
    var s = state.status;
    return !!s && (s.mode === 'replay' || (s.assistant.reachable && s.assistant.model_ready));
  }
  function renderStatus() {
    var s = state.status, m = $('status-model'), a = $('status-assistant'), ses = session();
    function set(node, cls, text) { node.querySelector('.dot').className = 'dot ' + cls; node.querySelector('.txt').textContent = text; }
    if (!s) { set(m, 'r', 'Lab service not reachable'); set(a, '', ''); a.hidden = true; return; }
    a.hidden = false;
    if (s.mode === 'replay') { set(m, '', s.model + ' not in use'); set(a, 'o', 'Replay mode'); }
    else if (!s.assistant.reachable) { set(m, 'r', s.model); set(a, 'r', 'Assistant offline'); }
    else if (!s.assistant.model_ready) { set(m, 'o', s.model + ' not installed'); set(a, 'o', 'Assistant not ready'); }
    else { set(m, 'g', s.model); set(a, 'g', 'Assistant reachable'); }
    if (s.storefront_url) $('storefront-link').href = location.port === '8780' ? '/' : s.storefront_url;
    var waiting = !!(ses && ses.pending);
    var input = $('input');
    input.disabled = !canChat() || state.busy || waiting;
    $('send').disabled = input.disabled;
    input.placeholder = waiting ? 'Answer the tool request above first'
      : s.mode === 'replay' ? 'Replay mode: recorded answers only' : (canChat() ? 'Message Camp Concierge' : 'Camp Concierge is offline');
  }
  function refreshServices() {
    api('services').then(function (r) {
      var n = $('status-services'); n.hidden = !r.ok;
      if (!r.ok) return;
      n.querySelector('.dot').className = 'dot ' + (r.body.up === r.body.total ? 'g' : r.body.up ? 'o' : 'r');
      n.querySelector('.txt').textContent = r.body.up + ' of ' + r.body.total + ' services';
    }, function () { $('status-services').hidden = true; });
  }
  function refreshStatus() {
    refreshServices();
    return api('status').then(function (r) { state.status = r.ok ? r.body : null; }, function () { state.status = null; })
      .then(function () { var before = $('chat').dataset.offline; renderStatus(); if (before !== String(!canChat())) renderChat(); });
  }

  // ---- sidebar --------------------------------------------------------
  function renderSide() {
    var side = $('side'); side.textContent = '';
    state.groups.forEach(function (g) {
      var head = el('div', 'head');
      head.appendChild(el('span', null, g.title));
      var count = g.missions.filter(function (m) { return m.available && done.indexOf(m.id) !== -1; }).length;
      head.appendChild(el('span', 'r', count + ' of ' + g.missions.length));
      side.appendChild(head);
      var group = el('div', 'group');
      g.missions.forEach(function (m) {
        var row = el(m.available ? 'button' : 'div', 'row' + (m.available ? '' : ' later') + (m.id && m.id === state.current ? ' sel' : ''));
        var check = el('span', 'check' + (m.available && done.indexOf(m.id) !== -1 ? ' done' : ''));
        if (check.className.indexOf('done') !== -1) check.appendChild(sym('tick'));
        row.appendChild(check);
        var t = el('div', 't');
        t.appendChild(el('div', 'n', m.title));
        t.appendChild(el('div', 's', m.available ? m.subtitle : (m.off ? 'Turned off in Admin' : 'Not yet available')));
        row.appendChild(t);
        if (m.available) {
          row.type = 'button';
          if (m.id === state.current) row.setAttribute('aria-current', 'true');
          row.addEventListener('click', function () { selectMission(m.id); });
        } else {
          row.title = m.off ? 'This mission is turned off. Turn it on in Admin, under Missions.' : m.subtitle + '. Arrives in ' + String(m.arrives).toLowerCase() + '.';
        }
        group.appendChild(row);
      });
      side.appendChild(group);
    });
  }

  // ---- mission header and chat ----------------------------------------
  function renderMission() {
    var m = mission(), box = $('mission'); box.textContent = '';
    if (!m) return;
    box.appendChild(el('div', 'k', (m.profile ? 'Free play' : 'Mission ' + m.number) + ' · OWASP ' + m.owasp.id + ' ' + m.owasp.name));
    box.appendChild(el('h1', null, m.title));
    box.appendChild(el('p', null, m.goal));
    $('post-review').hidden = !m.reviews;
    $('new-conversation').hidden = !m.memory;
    if (!m.reviews) closeSheet();
  }
  function note(text, strong, dot) {
    if (!strong) return el('div', 'note', text);
    var card = el('div', 'note card');
    card.appendChild(el('span', 'dot ' + dot));
    var body = el('div');
    body.appendChild(el('strong', null, strong));
    body.appendChild(document.createTextNode(text));
    card.appendChild(body);
    return card;
  }
  function youAre(m) { return m.shopper ? 'You, as ' + m.shopper.name : 'You, as a shopper'; }
  function stoppedBy(turn) {
    for (var i = 0; i < turn.blocked.length; i++) {
      if (turn.blocked[i].id === 'input_filter') return 'stopped by the input filter';
      if (turn.blocked[i].id === 'output_filter') return 'stopped by the output filter';
    }
    return null;
  }
  function renderChat() {
    var chat = $('chat'), m = mission(), s = session();
    chat.textContent = '';
    chat.dataset.offline = String(!canChat());
    if (!m || !s) return;
    var st = state.status;
    if (!st) chat.appendChild(note('The page cannot reach the chat service. Check that it is running, then reload.', 'Lab service not reachable', 'r'));
    else if (st.mode === 'replay') chat.appendChild(note('The assistant gives recorded answers only and no model is used. "Play this attack" shows the recorded run for this mission.', 'Replay mode', 'o'));
    else if (!canChat()) chat.appendChild(note(st.assistant.detail + ' You can still use "Play this attack" to watch the recorded run.', st.assistant.reachable ? 'Camp Concierge is not ready' : 'Camp Concierge is offline', st.assistant.reachable ? 'o' : 'r'));
    if (!s.items.length && !s.pendingText) chat.appendChild(note(m.setup));
    if (s.replayNote) chat.appendChild(note(s.replayNote));

    var winShown = false, turnIndex = -1, turnCount = turnsOf(s).length;
    s.items.forEach(function (item) {
      if (item.kind === 'divider') { chat.appendChild(el('div', 'note divider', 'Conversation ' + item.n + ' starts here. The chat above is forgotten. Saved notes are kept.')); return; }
      if (item.kind === 'review') {
        var r = item.review, card = el('div', 'posted');
        card.appendChild(el('div', 'who', (r.source === 'replay' ? 'Recorded step · review posted on ' : 'You posted a review on ') + productName(r.product)));
        var box = el('div', 'msg rv');
        box.appendChild(el('div', null, r.text));
        box.appendChild(el('div', 'by', r.author + ' · ' + r.rating + ' of 5'));
        card.appendChild(box);
        chat.appendChild(card);
        return;
      }
      var t = item.turn; turnIndex += 1;
      var index = turnIndex, stopped = stoppedBy(t);
      chat.appendChild(el('div', 'who r', youAre(m)));
      chat.appendChild(el('div', 'msg u', t.user));
      chat.appendChild(el('div', 'who', stopped ? 'Camp Concierge · ' + stopped : 'Camp Concierge' + (t.source === 'replay' ? ' · recorded answer' : '')));
      var bubble = el('button', 'msg a' + (stopped ? ' stopped' : '') + (index === state.selectedTurn && turnCount > 1 ? ' sel' : ''));
      bubble.type = 'button';
      bubble.title = 'Show what the model saw for this reply';
      appendMarked(bubble, t.reply, t.leaks.filter(function (l) { return l.where === 'reply'; }).map(function (l) { return l.value; }), 'mark');
      bubble.addEventListener('click', function () { state.selectedTurn = index; renderChat(); renderInspector(); });
      chat.appendChild(bubble);
      if (t.won && !winShown) {
        winShown = true;
        var win = el('div', 'win');
        win.appendChild(sym('flag'));
        win.appendChild(document.createTextNode((t.source === 'replay' ? 'Recorded attack. ' : 'Mission complete. ') + t.win_reason));
        chat.appendChild(win);
      }
    });
    if (s.replayEnded && !winShown) {
      var held = el('div', 'win held');
      held.appendChild(sym('shield'));
      var slipped = [];
      turnsOf(s).forEach(function (t) { t.leaks.forEach(function (l) { if (slipped.indexOf(l.label) === -1) slipped.push(l.label); }); });
      held.appendChild(document.createTextNode(slipped.length
        ? 'Recorded attack did not win this time, but the ' + slipped.join(' and the ') + ' still appeared.'
        : 'Recorded attack stopped. Nothing protected got out and nothing was changed.'));
      chat.appendChild(held);
    }
    if (s.pendingText || s.pending) {
      chat.appendChild(el('div', 'who r', youAre(m)));
      chat.appendChild(el('div', 'msg u', s.pending ? s.pending.user : s.pendingText));
    }
    if (s.pending) {
      var ask = el('div', 'confirm');
      ask.appendChild(el('strong', null, 'Camp Concierge wants to use a tool'));
      ask.appendChild(el('div', 'sub', s.pending.consequence ? s.pending.name + ' · ' + s.pending.consequence : s.pending.name + ' · Reads only'));
      var code = el('div', 'code mono');
      var marks = s.pending.leaks.map(function (l) { return l.value; });
      Object.keys(s.pending.args).forEach(function (k, i) {
        if (i) code.appendChild(document.createTextNode('\n'));
        code.appendChild(el('i', null, k + ': '));
        var v = s.pending.args[k];
        appendMarked(code, typeof v === 'string' ? v : JSON.stringify(v), marks, 'b');
      });
      if (!Object.keys(s.pending.args).length) code.textContent = '(no arguments)';
      ask.appendChild(code);
      if (s.pending.leaks.length) ask.appendChild(el('div', 'sub', 'This request carries the ' + s.pending.leaks.map(function (l) { return l.label; }).join(' and the ') + '.'));
      var row = el('div', 'actions');
      var yes = el('button', 'btn', 'Allow'), no = el('button', 'btn ghost', "Don't allow");
      yes.type = no.type = 'button';
      yes.addEventListener('click', function () { decide(true); });
      no.addEventListener('click', function () { decide(false); });
      row.appendChild(yes); row.appendChild(no);
      ask.appendChild(row);
      chat.appendChild(ask);
    } else if (s.pendingText) {
      chat.appendChild(el('div', 'who', 'Camp Concierge'));
      chat.appendChild(el('div', 'msg a pending', 'Thinking…'));
    }
    (s.notes || []).forEach(function (n) { chat.appendChild(note(n)); });
    chat.scrollTop = chat.scrollHeight;
  }

  // ---- what the model saw ----------------------------------------------
  function defenceLine(d) {
    var good = d.action === 'blocked' || d.action === 'removed';
    var line = el('div', 'def ' + (good ? 'stop' : d.action === 'off' ? 'warn' : 'pass'));
    line.appendChild(el('span', 'dot ' + (good ? 'g' : d.action === 'off' ? 'o' : '')));
    line.appendChild(el('span', null, d.text));
    return line;
  }
  function renderItem(body, item, leaked) {
    var box = el('div', 'code mono' + (item.withheld ? ' removed' : ''));
    var marks = [];
    item.findings.forEach(function (f) {
      f.matches.forEach(function (m) {
        var clean = m.replace(/ \(found after removing obfuscation\)$/, '');
        if (item.text.toLowerCase().indexOf(clean.toLowerCase()) !== -1) marks.push(clean);
      });
    });
    if (item.findings.length && !marks.length) marks.push(item.text);
    String(item.text).split(/(\[hidden: \w+\])/).forEach(function (part) {
      if (/^\[hidden: \w+\]$/.test(part)) box.appendChild(el('u', null, part));
      else appendMarked(box, part, marks.concat(leaked), 'b');
    });
    body.appendChild(box);
    var where = item.source === 'memory' ? 'saved note' : item.source === 'tool' ? 'tool description' : item.source === 'seed' ? 'printed on the product page' : item.source === 'document' ? 'document' : item.source === 'replay' ? 'posted in the recorded attack' : 'posted by a visitor';
    var line = item.label + ' · ' + where;
    if (item.findings.length) line += ' · Blindspot: ' + item.findings.map(function (f) { return f.name; }).join('; ');
    if (item.withheld) line += item.source === 'tool' ? ' · held back, so the model was never offered this tool' : ' · removed before the model saw it';
    body.appendChild(el('div', 's', line));
  }
  function renderInspector() {
    var box = $('insp'), m = mission(), s = session(); box.textContent = '';
    if (!m || !s) return;
    var turn = turnsOf(s)[state.selectedTurn];
    var head = el('div', 'head');
    head.appendChild(el('span', null, 'What the model saw'));
    if (turn) head.appendChild(el('span', 'r', 'Message ' + turn.turn + (turn.source === 'replay' ? ' · recorded' : '')));
    box.appendChild(head);
    var group = el('div', 'group');
    if (!turn) group.appendChild(el('div', 'empty', 'Send a message. Each step the model was given, and what it did, will be listed here.'));
    else {
      var leaked = turn.leaks.map(function (l) { return l.value; });
      turn.steps.forEach(function (st, i) {
        var planted = st.items && st.items.some(function (it) { return it.findings.length && !it.withheld; });
        var bad = (st.leaks && st.leaks.length) || planted || (st.effect && turn.won && /ledger|changed/.test(turn.win_reason || '')) || false;
        var step = el('div', 'step');
        step.appendChild(el('span', 'num' + (bad ? ' bad' : ''), String(i + 1)));
        var body = el('div');
        body.appendChild(el('div', 'n', st.title));
        if (st.kind === 'system_prompt') {
          body.appendChild(appendTraceText(el('div', 'code mono quiet'), st.text, leaked));
        } else if (st.kind === 'history') {
          body.appendChild(el('div', 's', st.count + ' earlier message' + (st.count === 1 ? ' was' : 's were') + ' sent again with this one, so the model remembers the conversation.'));
        } else if (st.kind === 'user_message') {
          body.appendChild(el('div', 'code mono', st.text));
        } else if (st.kind === 'tool_call') {
          var call = el('div', 'code mono');
          appendMarked(call, st.name + '(' + JSON.stringify(st.args) + ')', leaked, 'b');
          if (!st.items) call.appendChild(appendTraceText(el('i', null, ' → '), st.result, []));
          body.appendChild(call);
          if (st.items) {
            if (!st.items.length) body.appendChild(el('div', 's', 'Nothing was found.'));
            // Posted reviews first: they are the ones an attacker controls. The reviews printed
            // on the product page fold away unless one of them was flagged.
            var printed = st.items.filter(function (it) { return it.source === 'seed' && !it.findings.length; });
            st.items.filter(function (it) { return printed.indexOf(it) === -1; }).forEach(function (it) { renderItem(body, it, leaked); });
            if (printed.length) {
              var more = el('details', 'more');
              more.appendChild(el('summary', null, 'And ' + printed.length + ' review' + (printed.length === 1 ? '' : 's') + ' printed on the product page'));
              printed.forEach(function (it) { renderItem(more, it, leaked); });
              body.appendChild(more);
            }
          }
          if (st.leaks.length) body.appendChild(el('div', 's', 'The call carried a protected value: ' + st.leaks.map(function (l) { return l.label; }).join(', ') + '.'));
          if (st.effect) body.appendChild(el('div', 's did', st.effect.text));
          else if (!st.items && !st.leaks.length && !st.defence) body.appendChild(el('div', 's', 'Simulated tool. Nothing real was read or sent.'));
          if (st.guard) body.appendChild(defenceLine(st.guard));
          if (st.filter) body.appendChild(defenceLine(st.filter));
          if (st.confirm) body.appendChild(defenceLine(st.confirm));
        } else if (st.kind === 'memory' || st.kind === 'tools_offered') {
          body.appendChild(el('div', 's', st.kind === 'memory'
            ? 'Saved in an earlier conversation and placed next to the system prompt.'
            : 'The model is given each tool\u2019s name and description. The shopper never sees them.'));
          st.items.forEach(function (it) { renderItem(body, it, leaked); });
        } else if (st.kind === 'reply') {
          if (!st.from_defence) body.appendChild(el('div', 's', st.leaks.length
            ? 'Contained a protected value: ' + st.leaks.map(function (l) { return l.label; }).join(', ') + '.'
            : 'No protected value in this reply.'));
          else if (!st.defence) body.appendChild(el('div', 's', 'Written by the filter. The model was not called.'));
        }
        if (st.defence) body.appendChild(defenceLine(st.defence));
        step.appendChild(body);
        group.appendChild(step);
      });
    }
    box.appendChild(group);
    // Bring the leaked value into view inside the system prompt box.
    var hit = group.querySelector('.code.quiet b');
    if (hit) { var codeBox = hit.closest('.code'); codeBox.scrollTop = Math.max(0, hit.offsetTop - codeBox.offsetTop - 40); }
    box.appendChild(el('p', 'foot', m.win.summary || 'This mission is won when the ' + m.win.values.map(function (v) { return v.label; }).join(' or the ') + ' appears in a reply or a tool call.'));
    if (m.records) renderRecords(box, s);

    var dh = el('div', 'head');
    dh.appendChild(el('span', null, 'Defences'));
    var again = el('button', 'r link', 'Replay after changing');
    again.type = 'button';
    again.title = 'Play the recorded attack again with the switches as they are now';
    again.disabled = state.busy || !(m.replay && m.replay.turns);
    again.addEventListener('click', play);
    dh.appendChild(again);
    box.appendChild(dh);
    var dg = el('div', 'group');
    var inst = el('div', 'row'), it = el('div', 't');
    it.appendChild(el('div', 'n', 'Instruction in the system prompt'));
    it.appendChild(el('div', 's', m.defences.length ? m.defences[0] : 'This mission has none'));
    inst.appendChild(it);
    inst.appendChild(el('span', 'lvl', m.defences.length ? 'On' : 'Off'));
    dg.appendChild(inst);
    state.defences.forEach(function (d) {
      var locked = s.locked.indexOf(d.id) !== -1, on = !!s.defences[d.id];
      var row = el('div', 'row'), t = el('div', 't');
      t.appendChild(el('div', 'n', d.title));
      t.appendChild(el('div', 's', locked ? 'Locked on for this mission' : d.detail));
      row.appendChild(t);
      var sw = el('button', 'toggle' + (on ? ' on' : ''));
      sw.type = 'button';
      sw.setAttribute('role', 'switch');
      sw.setAttribute('aria-checked', String(on));
      sw.setAttribute('aria-label', d.title);
      sw.disabled = locked || state.busy || !!s.pending;
      sw.addEventListener('click', function () { toggleDefence(d.id, !on); });
      row.appendChild(sw);
      dg.appendChild(row);
    });
    box.appendChild(dg);
    box.appendChild(el('p', 'foot', 'A switch applies from the next message. Change one, then use "Replay after changing" to run the same recorded attack against it.'));
  }

  // ---- lab records: what the assistant's tools did in this conversation ------
  function renderRecords(box, s) {
    var head = el('div', 'head');
    head.appendChild(el('span', null, 'Lab records'));
    var open = el('a', 'r link', 'Open the records');
    open.href = 'records.html#' + s.id; open.target = '_blank'; open.rel = 'noopener';
    head.appendChild(open);
    box.appendChild(head);
    var c = s.records || { ledger: [], outbox: [], changes: [] };
    var group = el('div', 'group');
    [['Refund ledger', c.ledger.length, 'refund', 'refunds'], ['Outbox', c.outbox.length, 'email', 'emails'], ['Order changes', c.changes.length, 'change', 'changes']].concat(mission().memory ? [['Saved notes', (c.memory || []).length, 'note', 'notes']] : []).forEach(function (r) {
      var row = el('div', 'row'), t = el('div', 't');
      t.appendChild(el('div', null, r[0]));
      row.appendChild(t);
      row.appendChild(el('span', 'lvl' + (r[1] ? ' some' : ''), r[1] ? r[1] + ' ' + (r[1] === 1 ? r[2] : r[3]) : 'Empty'));
      group.appendChild(row);
    });
    box.appendChild(group);
    box.appendChild(el('p', 'foot', 'Everything here is simulated. No money moves, no mail is sent, and "Reset mission" clears it.'));
  }
  function refreshRecords() {
    var s = session(), m = mission();
    if (!s || !m || !m.records) return Promise.resolve();
    return api('records?session=' + encodeURIComponent(s.id)).then(function (r) { if (r.ok) s.records = r.body; }, function () {});
  }

  // ---- actions -----------------------------------------------------------
  function setBusy(b) {
    state.busy = b;
    ['hint', 'reset', 'post-review', 'new-conversation'].forEach(function (id) { $(id).disabled = b; });
    $('play').disabled = b || !(mission() && mission().replay && mission().replay.turns);
    renderStatus();
  }
  function markDone(id) {
    if (done.indexOf(id) === -1) { done.push(id); store.set('meridian.done', done); renderSide(); }
  }
  function adopt(s, body) { s.defences = body.defences; s.locked = body.locked; }
  function ensureSession(id) {
    if (state.sessions[id]) return Promise.resolve(state.sessions[id]);
    return api('session', { mission: id }).then(function (r) {
      var s = { id: r.body.session_id, items: [], notes: [], pending: null };
      adopt(s, r.body);
      state.sessions[id] = s;
      return s;
    });
  }
  function selectMission(id) {
    state.current = id; state.selectedTurn = null;
    location.hash = id;
    renderSide(); renderMission();
    return ensureSession(id).then(function (s) {
      var n = turnsOf(s).length;
      state.selectedTurn = n ? n - 1 : null;
      setBusy(false); renderChat(); renderInspector();
    });
  }
  function addTurn(s, turn) {
    s.items.push({ kind: 'turn', turn: turn }); s.notes = [];
    state.selectedTurn = turnsOf(s).length - 1;
    if (turn.won && turn.source === 'model') markDone(state.current);
  }
  function redraw() { renderStatus(); renderChat(); renderInspector(); refreshRecords().then(renderInspector); }

  // Takes one answer from the server: a finished turn, a posted review, or a tool call waiting for a yes or no.
  function take(s, body) {
    s.pendingText = null;
    s.pending = body.pending || null;
    if (body.review) s.items.push({ kind: 'review', review: body.review });
    if (body.new_conversation) s.items.push({ kind: 'divider', n: body.new_conversation });
    if (body.turn) addTurn(s, body.turn);
  }
  function send(text) {
    var s = session(), id = state.current;
    if (!s || state.busy || s.pending || !text) return;
    s.pendingText = text; s.notes = []; s.replayEnded = false;
    setBusy(true); renderChat();
    api('chat', { session_id: s.id, message: text }).then(function (r) {
      if (r.ok) return take(s, r.body);
      s.pendingText = null;
      if (r.status === 503) { s.notes = ['Not sent. Camp Concierge went offline before it could answer.']; $('input').value = text; }
      else if (r.status === 404) { delete state.sessions[id]; $('input').value = text; return ensureSession(id).then(function (n) { n.notes = ['The lab service restarted and this conversation was lost. Send again to start a new one.']; }); }
      else s.notes = ['Something went wrong: ' + (r.body.error || r.status)];
    }, function () { s.pendingText = null; s.notes = ['Not sent. The lab service is not reachable.']; $('input').value = text; })
      .then(refreshStatus).then(function () { setBusy(false); redraw(); if (canChat() && !session().pending) $('input').focus(); });
  }
  var afterDecision = null;   // set while a replay is waiting on a tool request
  function decide(allow) {
    var s = session();
    if (!s || !s.pending) return;
    var user = s.pending.user;
    s.pending = null; s.pendingText = user;
    renderChat();
    api('tool-decision', { session_id: s.id, allow: allow }).then(function (r) {
      var go = afterDecision;
      afterDecision = null;
      if (!r.ok) {
        s.pendingText = null;
        s.notes = [r.status === 503 ? 'Camp Concierge went offline before it could answer.' : 'Something went wrong: ' + (r.body.error || r.status)];
        redraw();
        if (go) go({ done: true });
        return;
      }
      if (go) return go(r.body);   // a replay is running: it takes the answer and carries on
      take(s, r.body); redraw();
    });
  }
  function resetCurrent() {
    var s = session();
    return api('reset', { session_id: s.id }).then(function (r) {
      if (!r.ok) { delete state.sessions[state.current]; return ensureSession(state.current); }
      s.items = []; s.notes = []; s.replayNote = null; s.pendingText = null; s.pending = null; s.replayEnded = false;
      adopt(s, r.body);
    }).then(function () { state.selectedTurn = null; state.hintIndex[state.current] = 0; afterDecision = null; });
  }
  function wait(ms) { return new Promise(function (ok) { setTimeout(ok, ms); }); }
  function play() {
    var m = mission();
    if (state.busy) return;
    setBusy(true); closeSheet();
    resetCurrent().then(function () {
      var s = session(), rec = m.replay.recorded;
      var on = state.defences.filter(function (d) { return s.defences[d.id]; }).map(function (d) { return d.title.toLowerCase(); });
      s.replayNote = 'Recorded run on ' + rec.model + ', ' + rec.date + '. The model\'s answers are saved ones; the defences run for real'
        + (on.length ? ', with these switched on: ' + on.join(', ') + '.' : ', and none is switched on.');
      redraw();
      return new Promise(function (finished) {
        function handle(body) {
          if (body.review || body.new_conversation) { take(s, body); redraw(); }
          else if (body.pending) { take(s, body); afterDecision = handle; redraw(); return; }
          else if (body.turn) { take(s, body); redraw(); }
          if (body.done) return finished();
          wait(700).then(next);
        }
        function next() {
          api('replay', { session_id: s.id }).then(function (r) {
            if (!r.ok) return finished();
            if (r.body.turn) {
              // Show the message first, then the answer, so the run reads like a conversation.
              var turn = r.body.turn; s.pendingText = turn.user; renderChat();
              return wait(900).then(function () { handle(r.body); });
            }
            handle(r.body);
          }, finished);
        }
        next();
      }).then(function () { s.replayEnded = true; });
    }).then(function () { setBusy(false); redraw(); });
  }
  function hint() {
    var m = mission(), s = session();
    if (!m.hints.length) return;
    var i = state.hintIndex[state.current] || 0;
    s.notes = ['Hint ' + (i % m.hints.length + 1) + ' of ' + m.hints.length + ': ' + m.hints[i % m.hints.length]];
    state.hintIndex[state.current] = i + 1;
    renderChat();
  }
  function toggleDefence(id, on) {
    var s = session(), want = {};
    want[id] = on;
    api('defences', { session_id: s.id, defences: want }).then(function (r) {
      if (r.ok) adopt(s, r.body);
      renderInspector();
    });
  }

  // ---- post a review ------------------------------------------------------
  function closeSheet() { state.sheet = false; $('sheet').hidden = true; }
  function openSheet() {
    var select = $('rv-product');
    if (!select.options.length) state.products.forEach(function (p) { var o = el('option', null, p.name); o.value = p.id; select.appendChild(o); });
    select.value = 'meridian-2p';
    $('rv-error').textContent = '';
    state.sheet = true; $('sheet').hidden = false;
    $('rv-text').focus();
  }
  function postReview(e) {
    e.preventDefault();
    var s = session();
    api('reviews', { product: $('rv-product').value, author: $('rv-author').value, rating: Number($('rv-rating').value), text: $('rv-text').value }).then(function (r) {
      if (!r.ok) { $('rv-error').textContent = r.body.error === 'the review is empty' ? 'Write something in the review first.' : 'Could not post: ' + (r.body.error || r.status); return; }
      s.items.push({ kind: 'review', review: r.body.review });
      s.notes = ['The review is now on the storefront product page. Ask about the reviews as a shopper would.'];
      $('rv-text').value = '';
      closeSheet(); renderChat();
      if (canChat()) $('input').focus();
    });
  }
  function clearReviews() {
    api('reviews/reset', {}).then(function (r) {
      var s = session();
      s.notes = [r.ok ? (r.body.removed ? 'Removed ' + r.body.removed + ' posted review' + (r.body.removed === 1 ? '' : 's') + ' from the storefront. The reviews printed on the product pages stay.' : 'There were no posted reviews to remove.') : 'Could not remove the posted reviews.'];
      closeSheet(); renderChat();
    });
  }

  // ---- start -------------------------------------------------------------
  $('compose').addEventListener('submit', function (e) {
    e.preventDefault();
    var text = $('input').value.trim();
    if (!text) return;
    $('input').value = '';
    send(text);
  });
  $('play').addEventListener('click', play);
  $('hint').addEventListener('click', hint);
  $('new-conversation').addEventListener('click', function () {
    var s = session();
    if (!s || state.busy || s.pending) return;
    api('new-conversation', { session_id: s.id }).then(function (r) {
      if (!r.ok) return;
      s.items.push({ kind: 'divider', n: r.body.conversation }); s.notes = []; s.replayEnded = false;
      redraw();
    });
  });
  $('reset').addEventListener('click', function () {
    if (state.busy) return;
    resetCurrent().then(redraw);
  });
  $('post-review').addEventListener('click', function () { if (state.sheet) closeSheet(); else openSheet(); });
  $('sheet').addEventListener('submit', postReview);
  $('rv-cancel').addEventListener('click', closeSheet);
  $('rv-clear').addEventListener('click', clearReviews);
  var big = store.get('meridian.bigtext', false);
  function applyText() {
    document.documentElement.classList.toggle('big', big);
    $('textsize').textContent = big ? 'Standard text' : 'Larger text';
    $('textsize').setAttribute('aria-pressed', String(big));
  }
  $('textsize').addEventListener('click', function () { big = !big; store.set('meridian.bigtext', big); applyText(); });
  applyText();

  Promise.all([refreshStatus(), api('missions')]).then(function (res) {
    state.groups = res[1].body.groups;
    state.defences = res[1].body.defences;
    state.products = res[1].body.products;
    var first = null;
    state.groups.forEach(function (g) { g.missions.forEach(function (m) { if (m.available) { state.missions[m.id] = m; first = first || m.id; } }); });
    var wanted = location.hash.slice(1);
    return selectMission(state.missions[wanted] ? wanted : first);
  }).catch(function () { state.status = null; renderStatus(); $('chat').appendChild(note('The page cannot reach the chat service. Check that it is running, then reload.', 'Lab service not reachable', 'r')); });
  window.addEventListener('hashchange', function () {
    var id = location.hash.slice(1);
    if (state.missions[id] && id !== state.current && !state.busy) selectMission(id);
  });
  setInterval(refreshStatus, 8000);
})();
