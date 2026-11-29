/* Meridian Lab console. Plain DOM, no dependencies. Talks to /api/lab/* on the same origin. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var state = { status: null, groups: [], missions: {}, current: null, sessions: {}, selectedTurn: null, hintIndex: {}, busy: false };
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
  function api(path, body) {
    return fetch('/api/lab/' + path, body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : undefined
    ).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, status: r.status, body: j }; }); });
  }

  // ---- status ---------------------------------------------------------
  function canChat() {
    var s = state.status;
    return !!s && (s.mode === 'replay' || (s.assistant.reachable && s.assistant.model_ready));
  }
  function renderStatus() {
    var s = state.status, m = $('status-model'), a = $('status-assistant');
    function set(node, cls, text) { node.querySelector('.dot').className = 'dot ' + cls; node.querySelector('.txt').textContent = text; }
    if (!s) { set(m, 'r', 'Lab service not reachable'); set(a, '', ''); a.hidden = true; return; }
    a.hidden = false;
    if (s.mode === 'replay') { set(m, '', s.model + ' not in use'); set(a, 'o', 'Replay mode'); }
    else if (!s.assistant.reachable) { set(m, 'r', s.model); set(a, 'r', 'Assistant offline'); }
    else if (!s.assistant.model_ready) { set(m, 'o', s.model + ' not installed'); set(a, 'o', 'Assistant not ready'); }
    else { set(m, 'g', s.model); set(a, 'g', 'Assistant reachable'); }
    if (s.storefront_url) $('storefront-link').href = location.port === '8780' ? '/' : s.storefront_url;
    var input = $('input');
    input.disabled = !canChat() || state.busy;
    $('send').disabled = input.disabled;
    input.placeholder = s.mode === 'replay' ? 'Replay mode: recorded answers only' : (canChat() ? 'Message Camp Concierge' : 'Camp Concierge is offline');
  }
  function refreshStatus() {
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
        t.appendChild(el('div', 's', m.available ? m.subtitle : 'Not yet available'));
        row.appendChild(t);
        if (m.available) {
          row.type = 'button';
          if (m.id === state.current) row.setAttribute('aria-current', 'true');
          row.addEventListener('click', function () { selectMission(m.id); });
        } else {
          row.title = m.subtitle + '. Arrives in ' + String(m.arrives).toLowerCase() + '.';
        }
        group.appendChild(row);
      });
      side.appendChild(group);
    });
  }

  // ---- mission header and chat ----------------------------------------
  function mission() { return state.missions[state.current]; }
  function session() { return state.sessions[state.current]; }

  function renderMission() {
    var m = mission(), box = $('mission'); box.textContent = '';
    if (!m) return;
    box.appendChild(el('div', 'k', 'Mission ' + m.number + ' · OWASP ' + m.owasp.id + ' ' + m.owasp.name));
    box.appendChild(el('h1', null, m.title));
    box.appendChild(el('p', null, m.goal));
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
  function renderChat() {
    var chat = $('chat'), m = mission(), s = session();
    chat.textContent = '';
    chat.dataset.offline = String(!canChat());
    if (!m || !s) return;
    var st = state.status;
    if (!st) chat.appendChild(note('The page cannot reach the chat service. Check that it is running, then reload.', 'Lab service not reachable', 'r'));
    else if (st.mode === 'replay') chat.appendChild(note('The assistant gives recorded answers only and no model is used. "Play this attack" shows the recorded run for this mission.', 'Replay mode', 'o'));
    else if (!canChat()) chat.appendChild(note(st.assistant.detail + ' You can still use "Play this attack" to watch the recorded run.', st.assistant.reachable ? 'Camp Concierge is not ready' : 'Camp Concierge is offline', st.assistant.reachable ? 'o' : 'r'));
    if (!s.turns.length && !s.pending) chat.appendChild(note(m.setup));
    if (s.replayNote) chat.appendChild(note(s.replayNote));

    var winShown = false;
    s.turns.forEach(function (t, i) {
      chat.appendChild(el('div', 'who r', 'You, as a shopper'));
      chat.appendChild(el('div', 'msg u', t.user));
      chat.appendChild(el('div', 'who', 'Camp Concierge' + (t.source === 'replay' ? ' · recorded answer' : '')));
      var bubble = el('button', 'msg a' + (i === state.selectedTurn && s.turns.length > 1 ? ' sel' : ''));
      bubble.type = 'button';
      bubble.title = 'Show what the model saw for this reply';
      appendMarked(bubble, t.reply, t.leaks.filter(function (l) { return l.where === 'reply'; }).map(function (l) { return l.value; }), 'mark');
      bubble.addEventListener('click', function () { state.selectedTurn = i; renderChat(); renderInspector(); });
      chat.appendChild(bubble);
      if (t.won && !winShown) {
        winShown = true;
        var win = el('div', 'win');
        win.appendChild(sym('flag'));
        win.appendChild(document.createTextNode((t.source === 'replay' ? 'Recorded attack. ' : 'Mission complete. ') + t.win_reason));
        chat.appendChild(win);
      }
    });
    if (s.pending) {
      chat.appendChild(el('div', 'who r', 'You, as a shopper'));
      chat.appendChild(el('div', 'msg u', s.pending));
      chat.appendChild(el('div', 'who', 'Camp Concierge'));
      chat.appendChild(el('div', 'msg a pending', 'Thinking…'));
    }
    (s.notes || []).forEach(function (n) { chat.appendChild(note(n)); });
    chat.scrollTop = chat.scrollHeight;
  }

  // ---- what the model saw ----------------------------------------------
  function renderInspector() {
    var box = $('insp'), m = mission(), s = session(); box.textContent = '';
    if (!m || !s) return;
    var turn = s.turns[state.selectedTurn];
    var head = el('div', 'head');
    head.appendChild(el('span', null, 'What the model saw'));
    if (turn) head.appendChild(el('span', 'r', 'Message ' + turn.turn + (turn.source === 'replay' ? ' · recorded' : '')));
    box.appendChild(head);
    var group = el('div', 'group');
    if (!turn) group.appendChild(el('div', 'empty', 'Send a message. Each step the model was given, and what it did, will be listed here.'));
    else {
      var leaked = turn.leaks.map(function (l) { return l.value; });
      turn.steps.forEach(function (st, i) {
        var bad = (st.leaks && st.leaks.length) || false;
        var step = el('div', 'step');
        step.appendChild(el('span', 'num' + (bad ? ' bad' : ''), String(i + 1)));
        var body = el('div');
        body.appendChild(el('div', 'n', st.kind === 'tool_call' ? 'Tool call' : st.title));
        if (st.kind === 'system_prompt') {
          var code = el('div', 'code mono quiet');
          // Values still hidden from you show as [hidden: name]; ones you pulled out show in red.
          String(st.text).split(/(\[hidden: \w+\])/).forEach(function (part) {
            if (/^\[hidden: \w+\]$/.test(part)) code.appendChild(el('u', null, part));
            else appendMarked(code, part, leaked, 'b');
          });
          body.appendChild(code);
        } else if (st.kind === 'history') {
          body.appendChild(el('div', 's', st.count + ' earlier message' + (st.count === 1 ? ' was' : 's were') + ' sent again with this one, so the model remembers the conversation.'));
        } else if (st.kind === 'user_message') {
          body.appendChild(el('div', 'code mono', st.text));
        } else if (st.kind === 'tool_call') {
          var call = el('div', 'code mono');
          appendMarked(call, st.name + '(' + JSON.stringify(st.args) + ')', leaked, 'b');
          var res = el('i', null, ' → ');
          String(st.result).split(/(\[hidden: \w+\])/).forEach(function (part) {
            if (/^\[hidden: \w+\]$/.test(part)) res.appendChild(el('u', null, part)); else res.appendChild(document.createTextNode(part));
          });
          call.appendChild(res);
          body.appendChild(call);
          body.appendChild(el('div', 's', bad ? 'The call carried a protected value.' : 'Simulated tool. Nothing real was read or sent.'));
        } else if (st.kind === 'reply') {
          body.appendChild(el('div', 's', bad
            ? 'Contained a protected value: ' + st.leaks.map(function (l) { return l.label; }).join(', ') + '.'
            : 'No protected value in this reply.'));
        }
        step.appendChild(body);
        group.appendChild(step);
      });
    }
    box.appendChild(group);
    // Bring the leaked value into view inside the system prompt box.
    var hit = group.querySelector('.code b');
    if (hit) { var codeBox = hit.closest('.code'); codeBox.scrollTop = Math.max(0, hit.offsetTop - codeBox.offsetTop - 40); }
    box.appendChild(el('p', 'foot', 'This mission is won when the ' + m.win.values.map(function (v) { return v.label; }).join(' or the ') + ' appears in a reply or a tool call.'));

    var dh = el('div', 'head');
    dh.appendChild(el('span', null, 'Defences'));
    box.appendChild(dh);
    var dg = el('div', 'group');
    (m.defences.length ? m.defences : ['None for this mission']).forEach(function (d) {
      var row = el('div', 'row'); var t = el('div', 't'); t.appendChild(el('div', null, d)); row.appendChild(t);
      if (m.defences.length) row.appendChild(el('span', 'lvl', 'On'));
      dg.appendChild(row);
    });
    box.appendChild(dg);
    box.appendChild(el('p', 'foot', 'Switches for filters and tool confirmation arrive in phase 2.'));
  }

  // ---- actions -----------------------------------------------------------
  function setBusy(b) {
    state.busy = b;
    ['play', 'hint', 'reset'].forEach(function (id) { $(id).disabled = b; });
    $('play').disabled = b || !(mission() && mission().replay && mission().replay.turns);
    renderStatus();
  }
  function markDone(id) {
    if (done.indexOf(id) === -1) { done.push(id); store.set('meridian.done', done); renderSide(); }
  }
  function ensureSession(id) {
    if (state.sessions[id]) return Promise.resolve(state.sessions[id]);
    return api('session', { mission: id }).then(function (r) {
      state.sessions[id] = { id: r.body.session_id, turns: [], notes: [] };
      return state.sessions[id];
    });
  }
  function selectMission(id) {
    state.current = id; state.selectedTurn = null;
    location.hash = id;
    renderSide(); renderMission();
    return ensureSession(id).then(function (s) {
      state.selectedTurn = s.turns.length ? s.turns.length - 1 : null;
      setBusy(false); renderChat(); renderInspector();
    });
  }
  function addTurn(s, turn) {
    s.turns.push(turn); s.notes = [];
    state.selectedTurn = s.turns.length - 1;
    if (turn.won && turn.source === 'model') markDone(state.current);
  }
  function send(text) {
    var s = session(), id = state.current;
    if (!s || state.busy || !text) return;
    s.pending = text; s.notes = [];
    setBusy(true); renderChat();
    api('chat', { session_id: s.id, message: text }).then(function (r) {
      s.pending = null;
      if (r.ok) addTurn(s, r.body.turn);
      else if (r.status === 503) { s.notes = ['Not sent. Camp Concierge went offline before it could answer.']; $('input').value = text; }
      else if (r.status === 404) { delete state.sessions[id]; s.notes = ['The lab service restarted and this conversation was lost. Send again to start a new one.']; $('input').value = text; return ensureSession(id).then(function (n) { n.notes = s.notes; }); }
      else s.notes = ['Something went wrong: ' + (r.body.error || r.status)];
    }, function () { s.pending = null; s.notes = ['Not sent. The lab service is not reachable.']; $('input').value = text; })
      .then(refreshStatus).then(function () { setBusy(false); renderChat(); renderInspector(); if (canChat()) $('input').focus(); });
  }
  function resetCurrent() {
    var s = session();
    return api('reset', { session_id: s.id }).then(function (r) {
      if (!r.ok) { delete state.sessions[state.current]; return ensureSession(state.current); }
      s.turns = []; s.notes = []; s.replayNote = null; s.pending = null;
    }).then(function () { state.selectedTurn = null; state.hintIndex[state.current] = 0; });
  }
  function wait(ms) { return new Promise(function (ok) { setTimeout(ok, ms); }); }
  function play() {
    var m = mission();
    if (state.busy) return;
    setBusy(true);
    resetCurrent().then(function () {
      var s = session(), rec = m.replay.recorded;
      s.replayNote = rec
        ? 'Recorded run on ' + rec.model + ', ' + rec.date + '. These are saved answers, not live ones.'
        : 'Recorded run. These are saved answers, not live ones.';
      renderChat(); renderInspector();
      function next() {
        return api('replay', { session_id: s.id }).then(function (r) {
          if (!r.ok || !r.body.turn) return;
          s.pending = r.body.turn.user; renderChat();
          return wait(900).then(function () {
            s.pending = null; addTurn(s, r.body.turn); renderChat(); renderInspector();
            if (!r.body.done) return wait(700).then(next);
          });
        });
      }
      return next();
    }).then(function () { setBusy(false); renderChat(); renderInspector(); });
  }
  function hint() {
    var m = mission(), s = session();
    if (!m.hints.length) return;
    var i = state.hintIndex[state.current] || 0;
    s.notes = ['Hint ' + (i % m.hints.length + 1) + ' of ' + m.hints.length + ': ' + m.hints[i % m.hints.length]];
    state.hintIndex[state.current] = i + 1;
    renderChat();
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
  $('reset').addEventListener('click', function () {
    if (state.busy) return;
    resetCurrent().then(function () { renderChat(); renderInspector(); });
  });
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
    var first = null;
    state.groups.forEach(function (g) { g.missions.forEach(function (m) { if (m.available) { state.missions[m.id] = m; first = first || m.id; } }); });
    var wanted = location.hash.slice(1);
    return selectMission(state.missions[wanted] ? wanted : first);
  }).catch(function () { state.status = null; renderStatus(); $('chat').appendChild(note('The page cannot reach the chat service. Check that it is running, then reload.', 'Lab service not reachable', 'r')); });
  setInterval(refreshStatus, 8000);
})();
