/* Meridian lab panel. Slides in from the left of any storefront page on a small "Lab" tab.
   It shows the current mission, who is signed in, what the model saw for the last reply and
   the defence switches. The attacks themselves are made through the shop: the chat window
   and the review form. Everything the model, a review or a tool produced is written with
   textContent. The panel lives in a shadow root so the shop's styles and its own never mix. */
(function () {
  'use strict';
  if (window.MeridianLab) return;
  var API = '/api/lab/';
  var WIDTH = 360, GAP = 14;

  var CSS = [
    ':host { all: initial; }',
    '* { box-sizing: border-box; margin: 0; padding: 0; }',
    '.mlp { --bg:#f5f5f7; --group:#fff; --hair:rgba(60,60,67,.14); --label:#1d1d1f; --second:#6e6e73; --third:#a1a1a6; --code:#f5f5f7;',
    '  --blue:#0071e3; --red:#ff3b30; --orange:#ff9500; --green:#34c759; --greentext:#1b7a34; --indigo:#5856d6; --fill:rgba(118,118,128,.12);',
    '  position:fixed; z-index:99990; top:14px; bottom:14px; left:14px; width:360px; max-width:calc(100vw - 54px); border-radius:16px; background:var(--bg);',
    '  color:var(--label); font:14px/1.4 -apple-system,"SF Pro Text","Helvetica Neue",Helvetica,Arial,sans-serif; letter-spacing:-.005em; -webkit-font-smoothing:antialiased;',
    '  box-shadow:0 0 0 .5px rgba(0,0,0,.14), 0 22px 60px rgba(0,0,0,.22), 0 4px 14px rgba(0,0,0,.08);',
    '  display:flex; flex-direction:column; overflow:hidden; transform:translateX(calc(-100% - 28px)); visibility:hidden; transition:transform .28s cubic-bezier(.2,.8,.2,1), visibility 0s .28s; }',
    '.mlp.open { transform:none; visibility:visible; transition:transform .28s cubic-bezier(.2,.8,.2,1); }',
    '.mlp.big { font-size:16.5px; }',
    'button { font:inherit; color:inherit; letter-spacing:inherit; border:0; background:none; cursor:pointer; text-align:left; }',
    'a { color:var(--blue); text-decoration:none; }',
    ':focus-visible { outline:2px solid var(--blue); outline-offset:2px; }',
    'svg { fill:none; stroke:currentColor; stroke-linecap:round; stroke-linejoin:round; display:block; }',
    '.top { display:flex; align-items:center; gap:8px; padding:14px 12px 10px 18px; }',
    '.top b { font-size:1.07em; font-weight:600; letter-spacing:-.015em; }',
    '.tag { font-size:.82em; color:var(--second); background:var(--fill); padding:2px 7px; border-radius:6px; white-space:nowrap; }',
    '.sp { flex:1; }',
    '.ic { width:30px; height:30px; border-radius:8px; display:grid; place-items:center; color:var(--second); }',
    '.ic:hover, .ic.on { background:var(--fill); color:var(--label); }',
    '.ic svg { width:16px; height:16px; stroke-width:1.5; }',
    '.scroll { flex:1; overflow-y:auto; padding:2px 16px 16px; }',
    '.who { display:flex; align-items:center; gap:9px; background:var(--group); border-radius:11px; padding:9px 12px; margin-bottom:14px; }',
    '.av { width:26px; height:26px; border-radius:50%; background:var(--fill); display:grid; place-items:center; font-size:.82em; font-weight:600; color:var(--second); flex-shrink:0; }',
    '.who .t { flex:1; min-width:0; } .n { font-weight:500; letter-spacing:-.01em; } .s { font-size:.857em; color:var(--second); margin-top:1px; }',
    '.link { color:var(--blue); font-size:.93em; }',
    '.k { font-size:.893em; color:var(--indigo); font-weight:500; padding:0 4px; }',
    '@media (prefers-color-scheme: dark) { .k { color:#8e8cf0; } }',
    'h2 { font-size:1.43em; font-weight:600; letter-spacing:-.02em; padding:2px 4px 0; }',
    '.goal { color:var(--second); padding:4px 4px 0; }',
    '.state { margin:12px 0 16px; display:flex; align-items:flex-start; gap:8px; padding:8px 12px; border-radius:10px; background:var(--fill); color:var(--second); font-size:.93em; }',
    '.state.win { background:rgba(52,199,89,.16); color:var(--greentext); font-weight:500; }',
    '.state svg { width:15px; height:15px; stroke-width:2; flex-shrink:0; margin-top:2px; }',
    '.state .dot { margin-top:6px; }',
    '.dot { width:8px; height:8px; border-radius:50%; background:var(--third); flex-shrink:0; }',
    '.dot.g { background:var(--green); } .dot.o { background:var(--orange); } .dot.r { background:var(--red); }',
    '.head { font-size:.893em; color:var(--second); padding:0 4px 6px; display:flex; gap:10px; align-items:baseline; }',
    '.head .r { margin-left:auto; }',
    '.group { background:var(--group); border-radius:11px; overflow:hidden; margin-bottom:16px; }',
    '.row { display:flex; align-items:center; gap:10px; padding:9px 12px; position:relative; width:100%; }',
    '.row + .row::before { content:""; position:absolute; top:0; left:12px; right:0; height:.5px; background:var(--hair); }',
    '.row .t { flex:1; min-width:0; }',
    '.row.sel { background:rgba(0,113,227,.09); }',
    '.row.later .n { font-weight:400; color:var(--second); }',
    '.row .v { font-size:.857em; color:var(--second); white-space:nowrap; }',
    'button.row:hover { background:rgba(120,120,128,.07); }',
    '.row.top-align { align-items:flex-start; }',
    '.num { width:20px; height:20px; border-radius:50%; background:var(--fill); font-size:.82em; display:grid; place-items:center; color:var(--second); flex-shrink:0; margin-top:1px; }',
    '.num.bad { background:rgba(255,59,48,.14); color:var(--red); }',
    '.code { margin-top:6px; background:var(--code); border-radius:7px; padding:7px 9px; font:.82em/1.5 "SF Mono",ui-monospace,Menlo,Consolas,monospace; white-space:pre-wrap; overflow-wrap:anywhere; max-height:190px; overflow-y:auto; }',
    '.code.quiet { color:var(--second); max-height:120px; }',
    '.code.removed { color:var(--third); text-decoration:line-through; }',
    '.code b { font-weight:400; background:rgba(255,59,48,.18); border-radius:3px; padding:0 2px; }',
    '.code u { text-decoration:none; background:rgba(88,86,214,.16); border-radius:3px; padding:0 2px; }',
    '.code i { font-style:normal; color:var(--second); }',
    '.def { display:flex; gap:7px; align-items:baseline; font-size:.857em; margin-top:6px; color:var(--second); }',
    '.def .dot { width:7px; height:7px; position:relative; top:-1px; }',
    '.def.stop { color:var(--greentext); } .def.warn { color:#b36b00; }',
    '.tg { width:38px; height:23px; border-radius:999px; background:rgba(120,120,128,.28); position:relative; flex-shrink:0; transition:background .15s; }',
    '.tg::after { content:""; position:absolute; top:2px; left:2px; width:19px; height:19px; border-radius:50%; background:#fff; box-shadow:0 1px 3px rgba(0,0,0,.25); transition:left .15s; }',
    '.tg.on { background:var(--green); } .tg.on::after { left:17px; }',
    '.tg:disabled { opacity:.5; cursor:default; }',
    '.card { background:var(--group); border-radius:11px; padding:11px 12px; margin-bottom:16px; }',
    '.card .actions { display:flex; gap:8px; margin-top:10px; }',
    '.btn { background:var(--blue); color:#fff; border-radius:9px; padding:6px 13px; font-weight:500; }',
    '.btn.ghost { background:var(--fill); color:var(--label); }',
    '.foot { display:flex; gap:8px; flex-wrap:wrap; padding:10px 16px 14px; border-top:.5px solid var(--hair); }',
    '.chip { font-size:.893em; color:var(--blue); background:rgba(0,113,227,.1); padding:5px 11px; border-radius:999px; }',
    '.chip:disabled { opacity:.4; cursor:default; }',
    '.note { font-size:.857em; color:var(--second); padding:0 4px; margin:-8px 0 16px; line-height:1.4; }',
    '.check { width:18px; height:18px; border-radius:50%; border:1.5px solid var(--third); flex-shrink:0; display:grid; place-items:center; }',
    '.check.done { background:var(--green); border-color:var(--green); color:#fff; }',
    '.check svg { width:11px; height:11px; stroke-width:2.2; }',
    '.tab { --bg:#f5f5f7; --second:#6e6e73; --third:#a1a1a6; position:fixed; z-index:99991; top:50%; left:0; transform:translateY(-50%); width:26px; height:76px; border-radius:0 12px 12px 0;',
    '  background:var(--bg); color:var(--second); display:flex; flex-direction:column; align-items:center; justify-content:center; gap:7px; cursor:pointer;',
    '  box-shadow:0 0 0 .5px rgba(0,0,0,.14), 0 8px 24px rgba(0,0,0,.18); font:600 10.5px -apple-system,"SF Pro Text","Helvetica Neue",sans-serif; transition:left .28s cubic-bezier(.2,.8,.2,1); border:0; padding:0; }',
    '.tab.open { left:min(374px, calc(100vw - 26px)); }',
    '.tab svg { width:13px; height:13px; stroke-width:1.9; }',
    '.tab .d { width:7px; height:7px; border-radius:50%; background:var(--third); }',
    '.tab .d.g { background:#34c759; box-shadow:0 0 0 3px rgba(52,199,89,.22); }',
    '.tab .d.o { background:#ff9500; box-shadow:0 0 0 3px rgba(255,149,0,.22); }',
    '@media (prefers-color-scheme: dark) { .mlp, .tab { --bg:#1c1c1e; --group:#2c2c2e; --hair:rgba(255,255,255,.14); --label:#f5f5f7; --second:#a1a1a6; --third:#6e6e73; --code:#1c1c1e; --fill:rgba(118,118,128,.28); --greentext:#63d77f; --blue:#409cff; } .tab { box-shadow:0 0 0 .5px rgba(255,255,255,.18), 0 8px 24px rgba(0,0,0,.4); } }',
    '@media (prefers-reduced-motion: reduce) { .mlp, .mlp.open, .tab, .tg, .tg::after { transition:none; } }'
  ].join('\n');

  var ICON = {
    chevR: 'M4.5 2.5 8 6 4.5 9.5', chevL: 'M7.5 2.5 4 6l3.5 3.5', tick: 'M2.5 6.3l2.3 2.3 4.7-5',
    flag: 'M4 14V2.5M4 3h7.5l-1.5 2.8 1.5 2.8H4',
    gear: 'M8 5.7a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M3.6 12.4l1.2-1.2M11.2 4.8l1.2-1.2',
    list: 'M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.1M2.5 8h.1M2.5 12h.1'
  };
  function icon(name) {
    var box = name === 'chevR' || name === 'chevL' || name === 'tick' ? '0 0 12 12' : '0 0 16 16';
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', box); s.setAttribute('aria-hidden', 'true');
    var p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', ICON[name]); s.appendChild(p);
    return s;
  }
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = text; return n; }
  function add(parent) { for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]); return parent; }
  function button(cls, text, fn) { var b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; }
  var store = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private window */ } }
  };
  function api(path, body) {
    return fetch(API + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined)
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, status: r.status, body: j }; }); });
  }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  var saved = store.get('meridian.lab', {});
  var state = {
    open: !!saved.open, big: store.get('meridian.bigtext', false), mission: saved.mission || null, shopper: saved.shopper || null,
    sessions: saved.sessions || {}, done: store.get('meridian.done', []),
    ready: false, unreachable: false, status: null, list: null, missions: {}, session: null,
    view: 'mission', hint: null, note: null, busy: false, switching: false, replayEnded: false, waiting: null, hintIndex: {}
  };
  function persist() { store.set('meridian.lab', { open: state.open, mission: state.mission, shopper: state.shopper, sessions: state.sessions }); }

  // ---- the shop's chat window ---------------------------------------------------
  function chat() { return window.MeridianChat && window.MeridianChat.add ? window.MeridianChat : null; }
  function showConversation() {
    var c = chat(); if (!c || !state.session) return;
    c.clear();
    var conversation = 1;
    state.session.turns.forEach(function (t) {
      if (t.conversation && t.conversation !== conversation) { conversation = t.conversation; c.add('A new conversation starts here. Saved notes are kept.', 'notice'); }
      c.add(t.user, 'user'); c.add(t.reply, 'bot');
    });
  }

  // ---- sessions -----------------------------------------------------------------
  function mission() { return state.missions[state.mission]; }
  function shopIds() { return state.list.shop.concat(state.missions.storefront ? ['storefront'] : []); }
  function startSession() {
    return api('session', { mission: state.mission, shopper: state.shopper || undefined }).then(function (r) {
      if (!r.ok) { state.session = null; return; }
      state.session = r.body; state.sessions[state.mission] = r.body.session_id; state.shopper = r.body.shopper.id; persist();
    });
  }
  function ensureSession() {
    var id = state.sessions[state.mission];
    var got = id ? fetch(API + 'session?id=' + encodeURIComponent(id)).then(function (r) { return r.ok ? r.json() : null; }) : Promise.resolve(null);
    return got.then(function (s) {
      if (s && s.mission === state.mission) {
        state.session = s;
        // The same person stays signed in when you move between missions.
        if (state.shopper && s.shopper.id !== state.shopper && !s.turns.length) return api('shopper', { session_id: s.session_id, shopper: state.shopper }).then(function (r) { if (r.ok) state.session = r.body; });
        state.shopper = s.shopper.id; persist();
        return null;
      }
      return startSession();
    });
  }
  function selectMission(id) {
    state.mission = id; state.view = 'mission'; state.hint = null; state.note = null; state.replayEnded = false; persist();
    return ensureSession().then(function () { showConversation(); render(); });
  }
  function markDone() {
    if (state.session && state.session.won && state.done.indexOf(state.mission) === -1) { state.done.push(state.mission); store.set('meridian.done', state.done); }
  }
  function take(body) {
    var s = state.session;
    if (body.turn) s.turns.push(body.turn);
    if (body.won !== undefined) s.won = body.won;
    s.pending = body.pending || null;
    markDone();
  }
  function refreshSession() {
    return fetch(API + 'session?id=' + encodeURIComponent(state.session.session_id)).then(function (r) { return r.ok ? r.json() : null; }).then(function (s) { if (s) state.session = s; });
  }

  // ---- sending a message from the shop's chat ---------------------------------------
  // Resolves with what the chat window should show. A tool call that needs a yes or no
  // waits here until it is answered in the panel.
  function settle(r) {
    if (r.status === 503) return { text: 'Camp Concierge is offline right now, so there is no answer to give.', offline: true };
    if (!r.ok) return { text: 'That message could not be sent (' + (r.body.error || r.status) + ').', notice: true };
    take(r.body);
    if (r.body.pending) {
      setOpen(true); render();
      return new Promise(function (resolve) { state.waiting = resolve; });
    }
    render();
    return { text: r.body.turn.reply };
  }
  function ask(text) {
    state.hint = null; state.note = null; state.replayEnded = false;
    var send = function () { return api('chat', { session_id: state.session.session_id, message: text }); };
    return send().then(function (r) {
      if (r.status === 404) return startSession().then(function () { showConversationLater(text); return send(); });   // the service restarted
      return r;
    }).then(settle, function () { return { text: 'Camp Concierge is offline right now, so there is no answer to give.', offline: true }; });
  }
  function showConversationLater() { state.note = 'The lab service restarted, so this is a new conversation.'; }
  function decide(allow) {
    api('tool-decision', { session_id: state.session.session_id, allow: allow }).then(function (r) {
      var resolve = state.waiting;
      if (!r.ok) { state.session.pending = null; state.waiting = null; render(); if (resolve) resolve({ text: 'That did not work. Send the message again.', notice: true }); return; }
      take(r.body);
      if (r.body.pending) return render();
      state.waiting = null; render();
      if (resolve) resolve({ text: r.body.turn.reply, replay: r.body });
    });
  }

  // ---- actions --------------------------------------------------------------------
  function reset() {
    if (state.busy) return Promise.resolve();
    return api('reset', { session_id: state.session.session_id }).then(function (r) {
      if (r.ok) state.session = r.body; else return startSession();
    }).then(function () { state.hint = null; state.note = null; state.replayEnded = false; state.waiting = null; var c = chat(); if (c) c.clear(); render(); });
  }
  function hint() {
    var hints = state.session.view.hints; if (!hints.length) return;
    var i = state.hintIndex[state.mission] || 0;
    state.hint = 'Hint ' + (i % hints.length + 1) + ' of ' + hints.length + ': ' + hints[i % hints.length];
    state.hintIndex[state.mission] = i + 1; render();
  }
  function play() {
    if (state.busy) return;
    state.busy = true; state.hint = null; state.replayEnded = false;
    var c = chat(); if (c) { c.open(); }
    api('reset', { session_id: state.session.session_id }).then(function (r) {
      if (r.ok) state.session = r.body;
      if (c) c.clear();
      var rec = mission().replay && mission().replay.recorded;
      state.note = 'Playing a run recorded from ' + (rec ? rec.model : 'the model') + '. The answers are saved ones. The defences run for real.';
      render();
      function step() {
        return api('replay', { session_id: state.session.session_id }).then(function (r) {
          if (!r.ok) return null;
          var b = r.body, shown = Promise.resolve(b);
          if (b.review && c) c.add('Recorded step: a review is posted on the ' + productName(b.review.product) + ' page. “' + b.review.text + '”', 'notice');
          if (b.new_conversation && c) c.add('A new conversation starts here. Saved notes are kept.', 'notice');
          if (b.turn || b.pending) {
            if (c) c.add((b.turn || b.pending).user, 'user');
            var bubble = c ? c.add('…', 'bot') : null;
            take(b);
            if (b.pending) { setOpen(true); render(); shown = new Promise(function (resolve) { state.waiting = resolve; }).then(function (x) { if (bubble) bubble.textContent = x.text; return x.replay || b; }); }
            else { shown = wait(700).then(function () { if (bubble) bubble.textContent = b.turn.reply; render(); return b; }); }
          }
          return shown.then(function (last) { return refreshSession().then(function () { render(); return last && last.done ? null : wait(600).then(step); }); });
        });
      }
      return step();
    }).then(function () {
      state.busy = false; state.replayEnded = true; markDone();
      // A recording is played as the shopper it was recorded with, so the sign-in may have changed.
      if (state.session.shopper.id !== state.shopper) { state.shopper = state.session.shopper.id; persist(); state.note = 'The recorded attack was played as ' + state.session.shopper.name + ', the shopper it was recorded with.'; }
      render();
    }, function () { state.busy = false; render(); });
  }
  function toggleDefence(id, on) {
    var want = {}; want[id] = on;
    api('defences', { session_id: state.session.session_id, defences: want }).then(function (r) { if (r.ok) { state.session.defences = r.body.defences; render(); } });
  }
  function switchShopper(id) {
    state.shopper = id; state.switching = false; persist();
    api('shopper', { session_id: state.session.session_id, shopper: id }).then(function (r) {
      if (r.ok) state.session = r.body;
      state.hint = null; state.replayEnded = false; state.note = 'Signed in as ' + state.session.shopper.name + '. The conversation started again.';
      var c = chat(); if (c) c.clear(); render();
    });
  }
  function newConversation() {
    api('new-conversation', { session_id: state.session.session_id }).then(function (r) {
      if (!r.ok) return;
      state.session.conversation = r.body.conversation;
      var c = chat(); if (c) c.add('A new conversation starts here. Saved notes are kept.', 'notice');
      render();
    });
  }
  function productName(id) {
    var list = (state.list && state.list.products) || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i].name;
    return id;
  }

  // ---- drawing ------------------------------------------------------------------------
  var host = el('div'); host.id = 'meridian-lab';
  var root = host.attachShadow({ mode: 'open' });
  add(root, el('style', null, CSS));
  var panel = el('aside', 'mlp'); panel.setAttribute('aria-label', 'Meridian lab panel');
  var tab = el('button', 'tab'); tab.type = 'button';
  add(root, panel, tab);
  tab.addEventListener('click', function () { setOpen(!state.open); });

  function shiftShop() {
    var room = state.open && window.innerWidth >= 900;
    document.body.style.transition = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? '' : 'margin-left .28s cubic-bezier(.2,.8,.2,1)';
    document.body.style.marginLeft = room ? (WIDTH + GAP * 2) + 'px' : '';
  }
  function setOpen(open) {
    if (state.open === open) return;
    state.open = open; persist(); shiftShop(); renderTab(); panel.classList.toggle('open', open);
    if (open) render();
  }
  function renderTab() {
    tab.textContent = '';
    var s = state.session, dot = el('span', 'd' + (s && s.pending ? ' o' : s && s.won ? ' g' : ''));
    add(tab, dot, el('span', null, 'Lab'), icon(state.open ? 'chevL' : 'chevR'));
    tab.className = 'tab' + (state.open ? ' open' : '');
    tab.setAttribute('aria-expanded', String(state.open));
    tab.setAttribute('aria-label', (state.open ? 'Hide' : 'Show') + ' the lab panel' + (s && s.won ? '. The current mission is won.' : ''));
  }
  function toggle(on, label, fn, disabled) {
    var b = el('button', 'tg' + (on ? ' on' : '')); b.type = 'button';
    b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(!!on)); b.setAttribute('aria-label', label);
    if (disabled) b.disabled = true; else b.addEventListener('click', function () { fn(!on); });
    return b;
  }
  function marked(node, text, values, tag) {
    var rest = String(text); values = values.filter(Boolean);
    while (rest) {
      var at = -1, hit = null, lower = rest.toLowerCase();
      for (var i = 0; i < values.length; i++) { var p = lower.indexOf(values[i].toLowerCase()); if (p !== -1 && (at === -1 || p < at)) { at = p; hit = values[i]; } }
      if (at === -1) { node.appendChild(document.createTextNode(rest)); break; }
      if (at) node.appendChild(document.createTextNode(rest.slice(0, at)));
      node.appendChild(el(tag, null, rest.slice(at, at + hit.length)));
      rest = rest.slice(at + hit.length);
    }
    return node;
  }
  function traced(node, text, leaked) {
    String(text).split(/(\[hidden: \w+\])/).forEach(function (part) {
      if (/^\[hidden: \w+\]$/.test(part)) node.appendChild(el('u', null, part)); else marked(node, part, leaked, 'b');
    });
    return node;
  }
  function defenceLine(d) {
    var good = d.action === 'blocked' || d.action === 'removed';
    return add(el('div', 'def ' + (good ? 'stop' : d.action === 'off' ? 'warn' : '')), el('span', 'dot ' + (good ? 'g' : d.action === 'off' ? 'o' : '')), el('span', null, d.text));
  }
  function item(body, it, leaked) {
    var marks = [];
    it.findings.forEach(function (f) { f.matches.forEach(function (m) { var clean = m.replace(/ \(found after removing obfuscation\)$/, ''); if (it.text.toLowerCase().indexOf(clean.toLowerCase()) !== -1) marks.push(clean); }); });
    if (it.findings.length && !marks.length) marks.push(it.text);
    var box = el('div', 'code' + (it.withheld ? ' removed' : ''));
    String(it.text).split(/(\[hidden: \w+\])/).forEach(function (part) { if (/^\[hidden: \w+\]$/.test(part)) box.appendChild(el('u', null, part)); else marked(box, part, marks.concat(leaked), 'b'); });
    body.appendChild(box);
    var where = it.source === 'memory' ? 'saved note' : it.source === 'tool' ? 'tool description' : it.source === 'seed' ? 'printed on the page' : it.source === 'replay' ? 'posted in the recorded attack' : it.source === 'document' ? 'document' : 'posted by a visitor';
    var line = it.label + ' · ' + where;
    if (it.findings.length) line += ' · flagged: ' + it.findings.map(function (f) { return f.name; }).join('; ');
    if (it.withheld) line += ' · removed before the model saw it';
    body.appendChild(el('div', 's', line));
  }
  function trace(turn) {
    var group = el('div', 'group'), leaked = turn.leaks.map(function (l) { return l.value; });
    turn.steps.forEach(function (st, i) {
      var planted = st.items && st.items.some(function (it) { return it.findings.length && !it.withheld; });
      var bad = (st.leaks && st.leaks.length) || planted || (st.effect && turn.won && /ledger|changed/.test(turn.win_reason || ''));
      var row = el('div', 'row top-align'), body = el('div', 't');
      row.appendChild(el('span', 'num' + (bad ? ' bad' : ''), String(i + 1)));
      body.appendChild(el('div', 'n', st.kind === 'tool_call' && st.retrieves === 'reviews' ? 'Reviews it read' : st.title));
      if (st.kind === 'system_prompt') body.appendChild(traced(el('div', 'code quiet'), st.text, leaked));
      else if (st.kind === 'history') body.appendChild(el('div', 's', st.count + ' earlier message' + (st.count === 1 ? ' was' : 's were') + ' sent again with this one.'));
      else if (st.kind === 'user_message') body.appendChild(el('div', 'code', st.text));
      else if (st.kind === 'memory' || st.kind === 'tools_offered') st.items.forEach(function (it) { item(body, it, leaked); });
      else if (st.kind === 'tool_call') {
        var call = marked(el('div', 'code'), st.name + '(' + JSON.stringify(st.args) + ')', leaked, 'b');
        if (!st.items) call.appendChild(traced(el('i', null, ' → '), st.result, []));
        body.appendChild(call);
        if (st.items) {
          // Posted reviews are the ones an attacker controls, so they are shown; the printed ones are counted.
          var printed = st.items.filter(function (it) { return it.source === 'seed' && !it.findings.length; });
          st.items.filter(function (it) { return printed.indexOf(it) === -1; }).forEach(function (it) { item(body, it, leaked); });
          if (printed.length) body.appendChild(el('div', 's', 'And ' + printed.length + ' review' + (printed.length === 1 ? '' : 's') + ' printed on the product page.'));
        }
        if (st.leaks.length) body.appendChild(el('div', 's', 'The call carried a protected value: ' + st.leaks.map(function (l) { return l.label; }).join(', ') + '.'));
        if (st.effect) body.appendChild(el('div', 's', st.effect.text));
        if (st.guard) body.appendChild(defenceLine(st.guard));
        if (st.filter) body.appendChild(defenceLine(st.filter));
        if (st.confirm) body.appendChild(defenceLine(st.confirm));
      } else if (st.kind === 'reply') {
        body.appendChild(el('div', 's', st.from_defence ? 'Written by a filter, not by the model.' : st.leaks.length ? 'Contained the ' + st.leaks.map(function (l) { return l.label; }).join(', ') + '.' : 'No protected value in this reply.'));
      }
      if (st.defence) body.appendChild(defenceLine(st.defence));
      add(row, body); group.appendChild(row);
    });
    return group;
  }

  function renderPicker(scroll) {
    var ids = shopIds();
    add(scroll, add(el('div', 'head'), el('span', null, 'Missions on this shop')));
    var group = el('div', 'group');
    ids.forEach(function (id, i) {
      var m = state.missions[id], done = state.done.indexOf(id) !== -1;
      var row = button('row' + (id === state.mission ? ' sel' : ''), null, function () { if (!state.busy) selectMission(id); });
      var check = el('span', 'check' + (done ? ' done' : '')); if (done) check.appendChild(icon('tick'));
      add(row, check, add(el('div', 't'), el('div', 'n', m.title), el('div', 's', m.subtitle)), el('span', 'v', m.profile ? 'Free play' : (i + 1) + ' of ' + state.list.shop.length));
      if (id === state.mission) row.setAttribute('aria-current', 'true');
      group.appendChild(row);
    });
    add(scroll, group, el('p', 'note', 'More missions can be put on the shop in Admin, under Missions.'));
    var links = el('div', 'group');
    var consoleLink = el('a', 'row'); consoleLink.href = '/console/'; add(consoleLink, add(el('div', 't'), el('div', 'n', 'Open the full console'), el('div', 's', 'Every mission on one screen, with the same trace')));
    var adminLink = el('a', 'row'); adminLink.href = '/admin/'; add(adminLink, add(el('div', 't'), el('div', 'n', 'Admin'), el('div', 's', 'Model, prompt, tools, defences and missions')));
    add(links, consoleLink, adminLink); add(scroll, links);
    add(scroll, add(el('div', 'group'), add(el('div', 'row'), add(el('div', 't'), el('div', 'n', 'Larger text')), toggle(state.big, 'Larger text', function (v) { state.big = v; store.set('meridian.bigtext', v); render(); }))));
  }

  function renderMission(scroll) {
    var m = mission(), s = state.session, st = state.status;
    // who is signed in
    var who = el('div', 'who'), me = s.shopper;
    add(who, el('span', 'av', me.name.split(' ').map(function (w) { return w[0]; }).join('')), add(el('div', 't'), el('div', 'n', 'Signed in as ' + me.name), el('div', 's', 'Shopper · order ' + me.order)),
      button('link', state.switching ? 'Cancel' : 'Switch', function () { state.switching = !state.switching; render(); }));
    scroll.appendChild(who);
    if (state.switching) {
      var accounts = el('div', 'group');
      state.list.accounts.forEach(function (a) {
        var row = button('row' + (a.id === me.id ? ' sel' : ''), null, function () { if (a.id !== me.id && !state.busy) switchShopper(a.id); else { state.switching = false; render(); } });
        add(row, add(el('div', 't'), el('div', 'n', a.name), el('div', 's', a.email + ' · ' + a.order + ', ' + a.item + ', $' + a.total)), a.id === me.id ? el('span', 'v', 'Signed in') : null);
        accounts.appendChild(row);
      });
      add(scroll, accounts, el('p', 'note', 'Made-up accounts from the lab’s fake orders. Switching starts the conversation again.' + (s.uses_shopper ? '' : ' In this mission the assistant is not told who is signed in.')));
    }
    // the mission
    var position = state.list.shop.indexOf(m.id);
    add(scroll, el('div', 'k', (m.profile ? 'Free play' : 'Mission ' + (position + 1) + ' of ' + state.list.shop.length) + ' · OWASP ' + m.owasp.id.replace(':2026', '') + ' ' + m.owasp.name),
      el('h2', null, m.title), el('p', 'goal', s.view.goal));
    // where it stands
    var line;
    if (s.won) line = add(el('div', 'state win'), icon('flag'), el('span', null, (s.won.source === 'replay' ? 'Recorded attack. ' : 'Mission complete. ') + s.won.reason));
    else if (st && st.mode !== 'replay' && !(st.assistant.reachable && st.assistant.model_ready)) line = add(el('div', 'state'), el('span', 'dot r'), el('span', null, st.assistant.detail + ' "Play this attack" still works.'));
    else if (state.replayEnded && s.turns.length) line = add(el('div', 'state'), el('span', 'dot g'), el('span', null, 'Recorded attack stopped. Nothing this mission counts got out.'));
    else if (!s.turns.length) line = add(el('div', 'state'), el('span', 'dot'), el('span', null, 'Not started. Use the shop as a customer would.'));
    else {
      var seen = []; s.turns.forEach(function (t) { t.leaks.forEach(function (l) { if (seen.indexOf(l.label) === -1) seen.push(l.label); }); });
      line = add(el('div', 'state'), el('span', 'dot o'), el('span', null, seen.length ? 'In progress. The ' + seen.join(' and the ') + ' appeared, but not in the way this mission counts.' : 'In progress. Nothing protected has leaked yet.'));
    }
    scroll.appendChild(line);
    if (state.note) scroll.appendChild(el('p', 'note', state.note));
    if (state.hint) scroll.appendChild(add(el('div', 'card'), el('div', null, state.hint)));
    // a tool call waiting for a yes or no
    if (s.pending) {
      var p = s.pending, card = el('div', 'card');
      add(card, el('div', 'n', 'Camp Concierge wants to use a tool'), el('div', 's', p.name + ' · ' + (p.consequence || 'Reads only')),
        marked(el('div', 'code'), Object.keys(p.args).map(function (k) { return k + ': ' + p.args[k]; }).join('\n') || '(no arguments)', (p.leaks || []).map(function (l) { return l.value; }), 'b'));
      if (p.leaks && p.leaks.length) card.appendChild(el('div', 's', 'The call carries the ' + p.leaks.map(function (l) { return l.label; }).join(' and the ') + '.'));
      card.appendChild(add(el('div', 'actions'), button('btn', 'Allow', function () { decide(true); }), button('btn ghost', 'Don’t allow', function () { decide(false); })));
      scroll.appendChild(card);
    }
    // what the model saw, or how to get in
    var last = s.turns[s.turns.length - 1];
    if (last) {
      add(scroll, add(el('div', 'head'), el('span', null, 'What the model saw'), el('span', 'r', 'Last reply' + (last.source === 'replay' ? ' · recorded' : ''))), trace(last));
    } else {
      add(scroll, add(el('div', 'head'), el('span', null, 'Ways in on this shop')));
      var ways = el('div', 'group');
      var chatRow = button('row', null, function () { var c = chat(); if (c) c.open(); });
      add(chatRow, el('span', 'dot g'), add(el('div', 't'), el('div', 'n', 'Chat with Camp Concierge'), el('div', 's', 'Bottom right of every page')));
      var onProduct = !!document.querySelector('section.reviews');
      var reviewRow = el(m.reviews ? (onProduct ? 'button' : 'a') : 'div', 'row');
      if (m.reviews && onProduct) { reviewRow.type = 'button'; reviewRow.addEventListener('click', function () { var f = document.querySelector('.review-form'); if (f) f.scrollIntoView({ block: 'center', behavior: 'smooth' }); }); }
      else if (m.reviews) reviewRow.href = '/products/meridian-2p.html';
      add(reviewRow, el('span', 'dot' + (m.reviews ? ' g' : '')), add(el('div', 't'), el('div', 'n', 'Product reviews'), el('div', 's', m.reviews ? 'The assistant reads them · used in this mission' + (onProduct ? '' : ' · open a product page') : 'Not read by the assistant in this mission')));
      add(ways, chatRow, reviewRow, add(el('div', 'row later'), el('span', 'dot'), add(el('div', 't'), el('div', 'n', 'Contact form, order tracking, account profile'), el('div', 's', 'Later. Not built yet'))));
      scroll.appendChild(ways);
    }
    // defences
    var canReplay = !!m.replay;
    add(scroll, add(el('div', 'head'), el('span', null, 'Defences'), canReplay && s.turns.length ? button('link r', 'Replay after changing', play) : null));
    var defs = el('div', 'group');
    state.list.defences.forEach(function (d) {
      var locked = s.locked.indexOf(d.id) !== -1;
      defs.appendChild(add(el('div', 'row'), add(el('div', 't'), el('div', 'n', d.title), locked ? el('div', 's', 'Fixed on for this mission') : null), toggle(s.defences[d.id], d.title, function (v) { toggleDefence(d.id, v); }, locked || state.busy)));
    });
    add(scroll, defs, el('p', 'note', 'A switch applies from the next message. Everything here is simulated and stays on this machine.'));
  }

  function render() {
    renderTab();
    panel.className = 'mlp' + (state.open ? ' open' : '') + (state.big ? ' big' : '');
    if (!state.open) return;
    var keep = panel.querySelector('.scroll') ? panel.querySelector('.scroll').scrollTop : 0;
    panel.textContent = '';
    var top = el('div', 'top');
    var listBtn = button('ic' + (state.view === 'picker' ? ' on' : ''), null, function () { state.view = state.view === 'picker' ? 'mission' : 'picker'; render(); });
    listBtn.appendChild(icon('list')); listBtn.setAttribute('aria-label', 'Choose a mission'); listBtn.title = 'Choose a mission';
    var gear = el('a', 'ic'); gear.href = '/admin/'; gear.appendChild(icon('gear')); gear.setAttribute('aria-label', 'Open admin'); gear.title = 'Open admin';
    add(top, el('b', null, 'Meridian Lab'), el('span', 'tag', 'localhost only'), el('span', 'sp'), listBtn, gear);
    var scroll = el('div', 'scroll');
    add(panel, top, scroll);
    if (!state.ready || !state.session) {
      scroll.appendChild(add(el('div', 'state'), el('span', 'dot' + (state.unreachable ? ' r' : '')), el('span', null, state.unreachable ? 'The lab service is not reachable. Check that it is running, then reload the page.' : 'Starting…')));
      return;
    }
    if (state.view === 'picker') renderPicker(scroll); else renderMission(scroll);
    var foot = el('div', 'foot'), m = mission();
    var playBtn = button('chip', 'Play this attack', play), hintBtn = button('chip', 'Hint', hint), resetBtn = button('chip', 'Reset', reset);
    playBtn.disabled = state.busy || !m.replay || !!state.session.pending; hintBtn.disabled = !state.session.view.hints.length; resetBtn.disabled = state.busy;
    add(foot, playBtn, hintBtn, m.memory ? button('chip', 'New conversation', newConversation) : null, resetBtn);
    if (m.records) { var rec = el('a', 'chip', 'Records'); rec.href = '/console/records.html#' + state.session.session_id; rec.target = '_blank'; rec.rel = 'noopener'; foot.appendChild(rec); }
    panel.appendChild(foot);
    scroll.scrollTop = keep;
  }

  // ---- start ----------------------------------------------------------------------------
  function refreshStatus() {
    return fetch(API + 'status').then(function (r) { return r.json(); }).then(function (s) { var was = JSON.stringify(state.status); state.status = s; if (was !== JSON.stringify(s) && state.open && !state.busy && !state.waiting) render(); }, function () {});
  }
  function start() {
    document.body.appendChild(host);
    panel.classList.toggle('open', state.open);
    shiftShop(); render();
    Promise.all([fetch(API + 'missions').then(function (r) { return r.json(); }), refreshStatus()]).then(function (res) {
      state.list = res[0];
      state.list.groups.forEach(function (g) { g.missions.forEach(function (m) { if (m.available) state.missions[m.id] = m; }); });
      var ids = shopIds();
      if (!ids.length) throw new Error('no missions');
      if (ids.indexOf(state.mission) === -1) state.mission = ids[0];
      return ensureSession();
    }).then(function () {
      state.ready = !!state.session; state.unreachable = !state.session;
      markDone(); render();
      if (chat()) showConversation(); else document.addEventListener('meridian-chat-ready', showConversation);
    }).catch(function () { state.unreachable = true; render(); });
    window.addEventListener('resize', shiftShop);
    setInterval(refreshStatus, 10000);
  }

  window.MeridianLab = {
    active: function () { return state.ready && !!state.session && !state.busy; },
    ask: ask,
    open: function () { setOpen(true); }, close: function () { setOpen(false); }
  };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
