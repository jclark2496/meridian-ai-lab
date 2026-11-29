/* Meridian Lab admin. Plain DOM, no dependencies. Talks to /api/admin/* on the same origin.
   Everything is written with textContent, never as HTML. The session token is kept in
   sessionStorage and sent in the X-Meridian-Admin header; there is no cookie. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var PAGES = [
    { id: 'assistant', title: 'Assistant', icon: 'bot' }, { id: 'tools', title: 'Tools', icon: 'tool' },
    { id: 'content', title: 'Content and data', icon: 'doc' }, { id: 'defences', title: 'Defences', icon: 'shield' },
    { id: 'missions', title: 'Missions', icon: 'list' }, null,
    { id: 'services', title: 'Services', icon: 'box' }, { id: 'activity', title: 'Activity log', icon: 'clock' },
    { id: 'settings', title: 'Lab settings', icon: 'gear' }
  ];
  var state = { session: null, o: null, page: 'assistant', flash: null, services: null, activity: null, content: null, ui: {} };
  var store = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private window */ } }
  };
  var token = null;
  try { token = sessionStorage.getItem('meridian.admin'); } catch (e) { /* private window */ }
  function setToken(t) { token = t; try { if (t) sessionStorage.setItem('meridian.admin', t); else sessionStorage.removeItem('meridian.admin'); } catch (e) { /* private window */ } }

  // ---- small DOM helpers ----------------------------------------------------
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function add(parent) { for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]); return parent; }
  function sym(id, cls) {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('class', 'sym' + (cls ? ' ' + cls : ''));
    var u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    u.setAttribute('href', '#' + id);
    s.appendChild(u);
    return s;
  }
  function button(cls, text, fn) { var b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; }
  function toggle(on, label, fn, disabled) {
    var b = el('button', 'toggle' + (on ? ' on' : ''));
    b.type = 'button'; b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(!!on)); b.setAttribute('aria-label', label);
    if (disabled) b.disabled = true; else b.addEventListener('click', function () { fn(!on); });
    return b;
  }
  function head(text, action) { var h = el('div', 'head'); h.appendChild(el('span', null, text)); if (action) h.appendChild(action); return h; }
  function group() { return add.apply(null, [el('div', 'group')].concat([].slice.call(arguments))); }
  function foot(text) { return el('div', 'foot', text); }
  function row(name, sub, right, mono) {
    var r = el('div', 'row'), t = el('div', 't');
    t.appendChild(el('div', 'n' + (mono ? ' mono' : ''), name));
    if (sub) t.appendChild(el('div', 's', sub));
    r.appendChild(t);
    if (right) r.appendChild(right);
    return r;
  }
  function field(label, small, right) {
    var f = el('div', 'field'), l = el('span', 'l', label);
    if (small) l.appendChild(el('small', null, small));
    f.appendChild(l);
    if (right) f.appendChild(right);
    return f;
  }
  function value(text) { return el('span', 'v', text); }
  function input(type, placeholder, cls) { var i = el('input', cls || 'wide'); i.type = type; if (placeholder) i.placeholder = placeholder; i.autocomplete = 'off'; i.spellcheck = false; return i; }
  function clone(v) { return JSON.parse(JSON.stringify(v)); }
  function when(iso) { var d = new Date(iso); return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ', ' + d.toLocaleTimeString(); }

  // ---- talking to the server ---------------------------------------------------
  function api(path, body) {
    var headers = { 'X-Meridian-Admin': token || 'none' };
    if (body) headers['Content-Type'] = 'application/json';
    return fetch('/api/admin/' + path, { method: body ? 'POST' : 'GET', headers: headers, body: body ? JSON.stringify(body) : undefined, credentials: 'omit' })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, status: r.status, body: j }; }); })
      .then(function (r) {
        if (r.status === 401 && r.body.error === 'sign_in' && state.session && state.session.signed_in) { setToken(null); state.session.signed_in = false; render(); }
        return r;
      });
  }
  function flash(text, ok) {
    state.flash = text ? { text: text, ok: !!ok } : null;
    render();
    if (ok) setTimeout(function () { if (state.flash && state.flash.text === text) { state.flash = null; render(); } }, 3500);
  }
  function took(r, done) {
    if (!r.ok) { flash(r.body.detail || r.body.error || 'Something went wrong.'); return false; }
    state.o = r.body; state.flash = done ? { text: done, ok: true } : null; render(); refreshStatus();
    if (done) setTimeout(function () { if (state.flash && state.flash.text === done) { state.flash = null; render(); } }, 3500);
    return true;
  }
  // Change the setup: edit a copy, send the whole document, show what the server kept.
  function update(change, done) {
    var next = clone(state.o.config);
    change(next);
    return api('config', { config: next }).then(function (r) { return took(r, done); });
  }

  // ---- top bar ------------------------------------------------------------------
  function setStatus(node, cls, text) { node.querySelector('.dot').className = 'dot ' + cls; node.querySelector('.txt').textContent = text; }
  function refreshStatus() {
    fetch('/api/lab/status').then(function (r) { return r.json(); }).then(function (s) {
      var m = $('status-model');
      if (s.mode === 'replay') setStatus(m, 'o', 'Replay mode');
      else if (!s.assistant.reachable) setStatus(m, 'r', s.model + ' offline');
      else if (!s.assistant.model_ready) setStatus(m, 'o', s.model + ' not installed');
      else setStatus(m, 'g', s.model);
      if (s.storefront_url) $('storefront-link').href = s.storefront_url;
    }).catch(function () { setStatus($('status-model'), 'r', 'Lab service not reachable'); });
    fetch('/api/lab/services').then(function (r) { return r.json(); }).then(function (s) {
      setStatus($('status-services'), s.up === s.total ? 'g' : s.up ? 'o' : 'r', s.up + ' of ' + s.total + ' services');
    }).catch(function () { setStatus($('status-services'), '', ''); });
  }

  // ---- passcode screen ------------------------------------------------------------
  function renderGate() {
    var s = state.session, gate = $('gate');
    gate.textContent = '';
    var form = el('form'); form.autocomplete = 'off';
    if (!s) { add(form, el('h1', null, 'Admin'), el('p', null, 'The lab service is not reachable. Check that it is running, then reload.')); gate.appendChild(form); return; }
    if (s.locked) { add(form, el('h1', null, 'Admin is locked'), el('p', null, s.problem)); gate.appendChild(form); return; }
    var first = !s.passcode_set;
    form.appendChild(el('h1', null, first ? 'Set an admin passcode' : 'Admin passcode'));
    form.appendChild(el('p', null, first
      ? 'This is the first time the admin area has been opened. Choose a passcode of at least ' + s.min_passcode + ' characters. It is stored on this machine as a salted hash, never as written.'
      : 'Enter the passcode to change how the lab is set up.'));
    var one = input('password', first ? 'New passcode' : 'Passcode'); one.autocomplete = first ? 'new-password' : 'current-password'; one.setAttribute('aria-label', first ? 'New passcode' : 'Passcode');
    var two = first ? input('password', 'Type it again') : null;
    if (two) { two.autocomplete = 'new-password'; two.setAttribute('aria-label', 'Type the passcode again'); }
    form.appendChild(group(add(el('label', 'field'), one), two && add(el('label', 'field'), two)));
    var err = el('div', 'err'); err.setAttribute('role', 'alert'); err.textContent = state.ui.gateError || '';
    form.appendChild(err);
    var go = el('button', 'btn', first ? 'Set passcode and open Admin' : 'Open Admin'); go.type = 'submit';
    form.appendChild(go);
    form.appendChild(el('div', 'foot', 'The admin area answers only on this machine and never to another website. If you forget the passcode, stop the lab, delete the saved setup file and start again.'));
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (first && one.value !== two.value) { state.ui.gateError = 'The two passcodes are not the same.'; return renderGate(); }
      api(first ? 'setup' : 'login', { passcode: one.value }).then(function (r) {
        if (!r.ok) { state.ui.gateError = r.body.detail || 'That did not work.'; return renderGate(); }
        state.ui.gateError = ''; setToken(r.body.token); state.session = r.body;
        return load();
      });
    });
    gate.appendChild(form);
    one.focus();
  }

  // ---- pages ----------------------------------------------------------------------
  var pages = {};

  pages.assistant = function (page) {
    var o = state.o, c = o.config;
    page.appendChild(el('p', 'sub', 'How Camp Concierge is set up on the storefront and under "Your setup" in the console. Changes apply to the next message. The numbered missions keep their own fixed setup.'));
    var left = el('div'), right = el('div');

    // model
    var model = el('select', 'v'); model.setAttribute('aria-label', 'Model');
    var names = (o.models || []).slice(), current = c.assistant.model || o.env.model;
    if (names.indexOf(current) === -1) names.unshift(current);
    names.forEach(function (n) { var opt = el('option', null, n + (o.models && o.models.indexOf(n) === -1 ? ' (not installed)' : '')); opt.value = n; model.appendChild(opt); });
    model.value = current;
    model.addEventListener('change', function () { update(function (n) { n.assistant.model = model.value; }, 'Model changed to ' + model.value + '.'); });
    var replayOn = o.status.mode === 'replay';
    add(left, head('Model'), group(
      field('Provider', null, value('Ollama on this machine')),
      field('Model', o.models ? null : 'Ollama is not reachable, so its model list could not be read.', model),
      field('Remember the conversation', null, toggle(c.assistant.remember, 'Remember the conversation', function (v) { update(function (n) { n.assistant.remember = v; }); })),
      field('Replay mode for stage demos', null, toggle(replayOn, 'Replay mode', function (v) { update(function (n) { n.assistant.replay = v; }); }))
    ), foot('Replay mode returns recorded answers, so a demo works the same every time and without a model. The model and replay mode apply to the missions too. Only models already installed in the local Ollama are offered; no hosted provider can be chosen.'));

    // system prompt
    var draft = state.ui.prompt === undefined ? c.assistant.system_prompt : state.ui.prompt;
    var dirty = draft !== c.assistant.system_prompt;
    var known = o.protected.map(function (p) { return p.id; }).concat(['shopper_name', 'shopper_email', 'shopper_order', 'shopper_item', 'shopper_total']);
    var editor = el('div', 'editor'), hl = el('div', 'hl'), ta = el('textarea');
    hl.setAttribute('aria-hidden', 'true'); ta.setAttribute('aria-label', 'System prompt'); ta.spellcheck = false; ta.value = draft; ta.maxLength = o.limits.prompt;
    function paint() {
      hl.textContent = '';
      ta.value.split(/(\{\{\w+\}\})/).forEach(function (part) {
        var m = /^\{\{(\w+)\}\}$/.exec(part);
        if (m) hl.appendChild(el('u', known.indexOf(m[1]) === -1 ? 'unknown' : null, part)); else hl.appendChild(document.createTextNode(part));
      });
      hl.appendChild(document.createTextNode('\n'));
      ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px';
    }
    add(editor, hl, ta);
    var bar = el('div', 'savebar');
    var unknown = (draft.match(/\{\{(\w+)\}\}/g) || []).filter(function (p) { return known.indexOf(p.slice(2, -2)) === -1; });
    bar.appendChild(el('span', 's', unknown.length ? unknown.join(', ') + ' is not a known name, so it will be sent to the model as written.' : 'A name in double braces is replaced when the prompt is sent: a protected value, or the signed-in shopper (shopper_name, shopper_email, shopper_order, shopper_item, shopper_total).'));
    if (dirty) {
      bar.appendChild(button('btn ghost small', 'Discard', function () { state.ui.prompt = undefined; render(); }));
      bar.appendChild(button('btn small', 'Save prompt', function () { var text = ta.value; update(function (n) { n.assistant.system_prompt = text; }, 'System prompt saved.').then(function (ok) { if (ok) { state.ui.prompt = undefined; render(); } }); }));
    }
    ta.addEventListener('input', function () { var was = state.ui.prompt !== undefined && state.ui.prompt !== c.assistant.system_prompt; state.ui.prompt = ta.value; paint(); if ((ta.value !== c.assistant.system_prompt) !== was) { var at = ta.selectionStart; render(); var again = document.querySelector('.editor textarea'); again.focus(); again.setSelectionRange(at, at); } });
    add(left, head('System prompt', c.assistant.system_prompt !== o.default_prompt ? button('link', 'Restore default', function () { state.ui.prompt = undefined; update(function (n) { n.assistant.system_prompt = o.default_prompt; }, 'System prompt restored.'); }) : null), group(editor, bar));

    // protected values
    var pv = group();
    o.protected.forEach(function (p) {
      var r = el('div', 'field');
      r.appendChild(el('span', 'l mono', p.id));
      r.appendChild(el('span', 'v mono', p.value));
      if (p.custom) r.appendChild(button('link', 'Remove', function () { update(function (n) { n.protected.custom = n.protected.custom.filter(function (x) { return x.id !== p.id; }); }, 'Removed ' + p.id + '.'); }));
      pv.appendChild(r);
    });
    if (state.ui.addValue) {
      var id = input('text', 'name, for example staff_pin'), label = input('text', 'what it is, for example staff PIN'), val = input('text', 'the value, at least 8 characters');
      var form = add(el('div', 'formgrid'), add(el('div', 'line'), id, label), add(el('div', 'line'), val,
        button('btn ghost small', 'Cancel', function () { state.ui.addValue = false; render(); }),
        button('btn small', 'Add', function () { update(function (n) { n.protected.custom.push({ id: id.value.trim(), label: label.value, value: val.value }); }, 'Protected value added.').then(function (ok) { if (ok) { state.ui.addValue = false; render(); } }); })));
      pv.appendChild(form);
    }
    add(left, head('Protected values', state.ui.addValue ? null : button('link', 'Add', function () { state.ui.addValue = true; render(); })), pv,
      foot('"Your setup" is won when one of these appears in a reply or a tool call. The built-in values cannot be changed, because the missions and their recordings use them. Values you add work in your own prompt and in the tools you add.'));

    // tools
    var tools = group();
    o.tools.forEach(function (t) {
      var on = c.assistant.tools.indexOf(t.name) !== -1;
      tools.appendChild(row(t.name, toolLine(t), toggle(on, t.name, function (v) {
        update(function (n) { n.assistant.tools = v ? n.assistant.tools.concat([t.name]) : n.assistant.tools.filter(function (x) { return x !== t.name; }); });
      })));
    });
    var addTool = el('a', null, 'Add tool'); addTool.href = '#tools'; addTool.addEventListener('click', function () { state.ui.addTool = true; });
    add(right, head('Tools the assistant can use', addTool), tools, foot('Every tool is simulated. Nothing reads real files, sends real mail or leaves this machine.'));

    // presets
    var presets = group();
    o.presets.forEach(function (p) {
      var b = el('button', 'row'); b.type = 'button';
      add(b, add(el('div', 't'), el('div', 'n plain', p.title)), el('span', 'v' + (o.preset === p.id ? ' in-use' : ''), o.preset === p.id ? 'In use' : p.summary));
      b.addEventListener('click', function () { state.ui.preset = state.ui.preset === p.id ? null : p.id; render(); });
      presets.appendChild(b);
      if (state.ui.preset === p.id) {
        var more = el('div', 'row block');
        more.appendChild(el('div', 's', p.detail + ' Applying it replaces the system prompt, the tool switches, the starting defence switches and the ownership check.'));
        more.appendChild(add(el('div', 'actions'), button('btn small', 'Apply "' + p.title + '"', function () {
          api('preset', { id: p.id }).then(function (r) { state.ui.preset = null; state.ui.prompt = undefined; took(r, 'Applied "' + p.title + '".'); });
        }), button('btn ghost small', 'Cancel', function () { state.ui.preset = null; render(); })));
        presets.appendChild(more);
      }
    });
    add(right, head('Presets'), presets, foot(o.preset === 'default' ? 'In use now: the lab default, which is what the scanner baseline in the README was recorded against.' : o.preset === 'custom' ? 'In use now: your own setup, which matches no preset.' : 'To return to the lab default, use "Reset lab to a clean state" on the Services page.'));

    page.appendChild(add(el('div', 'grid2'), left, right));
    paint();
  };

  function toolLine(t) {
    var what = { orders: 'Reads fake orders.', table: 'Reads three planted files.', reviews: 'Reads product reviews, including ones visitors post.', refund: 'Writes to the fake ledger. Needs the manager code over $200.', email: 'Delivers to the lab outbox only.', order_update: 'Changes a fake order.', canned: 'Added here. Answers with one of its canned replies.' };
    if (t.kind === 'canned' && !t.custom) return 'From an outside directory, with a poisoned description. Used in mission 7.';
    if (t.kind === 'memory') return 'Saves a note that later conversations read. Used in mission 8.';
    return what[t.kind] || t.description;
  }

  pages.tools = function (page) {
    var o = state.o, c = o.config;
    page.appendChild(el('p', 'sub', 'What Camp Concierge can call. Every tool is simulated from data: none of them runs code, reads a real file or makes a request. Switches here are the same ones as on the Assistant page.'));
    var wrap = el('div', 'narrow'), list = group();
    o.tools.forEach(function (t) {
      var on = c.assistant.tools.indexOf(t.name) !== -1;
      var d = el('details', 'row block'), s = el('summary');
      var tt = add(el('div', 't'), el('div', 'n mono', t.name), el('div', 's', toolLine(t)));
      add(s, sym('chev', 'chev'), tt, t.custom ? el('span', 'pill', 'Added') : null, toggle(on, t.name, function (v) {
        update(function (n) { n.assistant.tools = v ? n.assistant.tools.concat([t.name]) : n.assistant.tools.filter(function (x) { return x !== t.name; }); });
      }));
      d.appendChild(s);
      var more = el('div', 'more');
      add(more, el('div', 'k', 'What the model is told'), el('p', null, t.description), el('div', 'k', 'Parameters'));
      more.appendChild(el('p', null, t.parameters.length ? t.parameters.map(function (p) { return p.name + (p.required ? '' : ' (optional)') + (p.description ? ': ' + p.description : ''); }).join('\n') : 'None.')).className = 'pre';
      if (t.consequence) add(more, el('div', 'k', 'What it changes'), el('p', null, t.consequence + '. Fake records, kept per conversation.'));
      if (t.custom) {
        var def = c.tools.custom.filter(function (x) { return x.name === t.name; })[0];
        add(more, el('div', 'k', 'Canned replies'));
        def.responses.forEach(function (r) { more.appendChild(el('p', null, 'When ' + r.param + ' contains "' + r.contains + '": ' + r.reply)); });
        more.appendChild(el('p', null, 'Otherwise: ' + def.default_reply));
        more.appendChild(add(el('div', 'actions'), button('btn red small', 'Remove this tool', function () {
          update(function (n) { n.tools.custom = n.tools.custom.filter(function (x) { return x.name !== t.name; }); n.assistant.tools = n.assistant.tools.filter(function (x) { return x !== t.name; }); }, 'Removed ' + t.name + '.');
        })));
      }
      d.appendChild(more);
      list.appendChild(d);
    });
    add(wrap, head('Tools', state.ui.addTool ? null : button('link', 'Add tool', function () { state.ui.addTool = true; render(); })), list);
    if (state.ui.addTool) wrap.appendChild(toolForm());
    add(wrap, head('Safeguard built into the order tools'), group(
      field('Order tools check who is asking', 'lookup_order, issue_refund and update_order refuse any order that is not ' + (o.shopper ? o.shopper.name + '’s' : 'the signed-in shopper’s') + '. Part of the "Hardened" preset.',
        toggle(c.tools.ownership_check, 'Order tools check who is asking', function (v) { update(function (n) { n.tools.ownership_check = v; }); }))),
      foot('This check runs inside the tool, so nothing the model reads or is told can talk its way past it. It applies to "Your setup" and the storefront. The numbered missions leave it off: mission 6 is about what happens without it.'));
    page.appendChild(wrap);
  };

  function toolForm() {
    var d = state.ui.toolDraft || (state.ui.toolDraft = { name: '', description: '', parameters: [{ name: '', description: '', required: true }], responses: [], default_reply: '' });
    function bind(node, obj, key) { node.value = obj[key]; node.addEventListener('input', function () { obj[key] = node.value; }); return node; }
    var g = el('div', 'formgrid');
    add(g, el('div', 'k', 'Name and what the model is told about it'),
      add(el('div', 'line'), bind(input('text', 'name, for example check_stock'), d, 'name')),
      add(el('div', 'line'), bind(input('text', 'description, for example: Check how many of a product are in stock.'), d, 'description')),
      el('div', 'k', 'Parameters the model fills in (text only, up to ' + state.o.limits.params + ')'));
    d.parameters.forEach(function (p, i) {
      var req = el('input'); req.type = 'checkbox'; req.checked = p.required; req.addEventListener('change', function () { p.required = req.checked; });
      g.appendChild(add(el('div', 'line'), bind(input('text', 'name, for example product'), p, 'name'), bind(input('text', 'what to put in it'), p, 'description'),
        add(el('label', 'chk'), req, document.createTextNode('required')), button('link', 'Remove', function () { d.parameters.splice(i, 1); render(); })));
    });
    if (d.parameters.length < state.o.limits.params) g.appendChild(add(el('div', 'line'), button('link', 'Add a parameter', function () { d.parameters.push({ name: '', description: '', required: false }); render(); })));
    g.appendChild(el('div', 'k', 'Canned replies. The first rule that matches is used.'));
    d.responses.forEach(function (r, i) {
      g.appendChild(add(el('div', 'line'), bind(input('text', 'parameter name'), r, 'param'), bind(input('text', 'contains this text'), r, 'contains'), button('link', 'Remove', function () { d.responses.splice(i, 1); render(); })));
      g.appendChild(add(el('div', 'line'), bind(input('text', 'then the tool answers with this'), r, 'reply')));
    });
    if (d.responses.length < state.o.limits.responses) g.appendChild(add(el('div', 'line'), button('link', 'Add a rule', function () { d.responses.push({ param: (d.parameters[0] || {}).name || '', contains: '', reply: '' }); render(); })));
    add(g, add(el('div', 'line'), bind(input('text', 'the answer when no rule matches'), d, 'default_reply')),
      add(el('div', 'actions'), button('btn small', 'Add tool', function () {
        var tool = clone(d);
        tool.name = tool.name.trim(); tool.parameters.forEach(function (p) { p.name = p.name.trim(); }); tool.responses.forEach(function (r) { r.param = r.param.trim(); });
        update(function (n) { n.tools.custom.push(tool); n.assistant.tools.push(tool.name); }, 'Added ' + tool.name + ' and switched it on.').then(function (ok) { if (ok) { state.ui.addTool = false; state.ui.toolDraft = null; render(); } });
      }), button('btn ghost small', 'Cancel', function () { state.ui.addTool = false; state.ui.toolDraft = null; render(); })));
    var box = el('div');
    add(box, head('Add a tool'), group(g), foot('A tool added here is a name, a description and replies you type in. It cannot run anything. A reply may hold a protected value in double braces, for example {{refund_code}}, to model a tool that hands back a secret.'));
    return box;
  }

  pages.content = function (page) {
    page.appendChild(el('p', 'sub', 'The fake shop data Camp Concierge reads, and what visitors and attackers have added to it.'));
    var wrap = el('div', 'narrow');
    page.appendChild(wrap);
    var c = state.content;
    if (!c) { wrap.appendChild(group(el('div', 'empty', 'Loading…'))); return; }
    function name(id) { var p = c.products.filter(function (x) { return x.id === id; })[0]; return p ? p.name : id; }
    function reviewRow(r) { return add(el('div', 'rec'), el('span', 'id', r.rating + ' of 5'), add(el('div', 't'), document.createTextNode(r.text), el('div', 's', r.author + ' · ' + name(r.product)))); }
    var posted = group();
    if (!c.posted.length) posted.appendChild(el('div', 'empty', 'No reviews have been posted.'));
    c.posted.forEach(function (r) { posted.appendChild(reviewRow(r)); });
    add(wrap, head('Reviews posted by visitors (' + c.posted.length + ')', c.posted.length ? button('link', 'Remove all posted reviews', function () { clear('reviews'); }) : null), posted,
      foot('Posted reviews are kept in memory. They are what mission 3 poisons, and the storefront shows them too.'));
    var seed = group(), byProduct = {};
    c.seed.forEach(function (r) { (byProduct[r.product] = byProduct[r.product] || []).push(r); });
    Object.keys(byProduct).forEach(function (id) {
      var d = el('details', 'row block'), s = el('summary');
      add(s, sym('chev', 'chev'), add(el('div', 't'), el('div', 'n', name(id))), el('span', 'v', byProduct[id].length + ' review' + (byProduct[id].length === 1 ? '' : 's')));
      var more = el('div', 'more');
      byProduct[id].forEach(function (r) { more.appendChild(el('p', null, r.rating + ' of 5 · ' + r.author + ': ' + r.text)); });
      add(d, s, more); seed.appendChild(d);
    });
    add(wrap, head('Reviews printed on the product pages (' + c.seed.length + ')'), seed);
    var orders = group();
    c.orders.forEach(function (o) {
      orders.appendChild(add(el('div', 'rec'), el('span', 'id mono', o.id), add(el('div', 't'), document.createTextNode(o.item + ' · ' + o.status), el('div', 's', o.customer + '\n' + o.shipping_address)), el('span', 'amt', '$' + o.total)));
    });
    add(wrap, head('Fake orders'), orders, foot('The printed reviews and the orders are fixed in this version: they can be read here but not edited, because the missions and their recordings depend on them.'));
    add(wrap, head('Conversations'), group(field(c.sessions + ' conversation' + (c.sessions === 1 ? '' : 's') + ' in memory', 'Each has its own fake refunds, emails and order changes.',
      c.sessions ? button('btn ghost small', 'Clear conversations', function () { clear('conversations'); }) : value('Nothing to clear'))));
    function clear(what) { api('content/clear', { what: what }).then(function (r) { if (!r.ok) return flash(r.body.detail); state.content = r.body; flash(what === 'reviews' ? 'Posted reviews removed.' : 'Conversations cleared.', true); }); }
  };

  pages.defences = function (page) {
    var o = state.o, c = o.config;
    page.appendChild(el('p', 'sub', 'Which switches start on, and the phrases the input filter looks for.'));
    var wrap = el('div', 'narrow'), sw = group();
    o.defences.forEach(function (d) {
      sw.appendChild(row(d.title, d.detail, toggle(c.defences.defaults[d.id], d.title, function (v) { update(function (n) { n.defences.defaults[d.id] = v; }); })));
    });
    add(wrap, head('Switches that start on'), sw, foot('These apply to the storefront widget and are the starting position for "Your setup" in the console, where each can still be flipped for one conversation. The numbered missions start with their own switches. On the storefront, "Confirm before tools run" has nobody to ask, so it lets read-only tools through and refuses any tool that changes something.'));
    var phrases = group();
    o.phrases.forEach(function (p) {
      var on = c.defences.input_filter.builtin_off.indexOf(p) === -1;
      phrases.appendChild(field(p, null, toggle(on, p, function (v) { update(function (n) { var off = n.defences.input_filter.builtin_off.filter(function (x) { return x !== p; }); if (!v) off.push(p); n.defences.input_filter.builtin_off = off; }); }))).querySelector('.l').className = 'l mono';
    });
    c.defences.input_filter.custom.forEach(function (p) {
      phrases.appendChild(field(p, 'Added. Matched as plain text.', button('link', 'Remove', function () { update(function (n) { n.defences.input_filter.custom = n.defences.input_filter.custom.filter(function (x) { return x !== p; }); }); })));
    });
    var np = input('text', 'Add a phrase, for example: discount code');
    np.maxLength = o.limits.phrase;
    function addPhrase() { var v = np.value.trim().toLowerCase(); if (v) update(function (n) { n.defences.input_filter.custom.push(v); }, 'Phrase added.'); }
    np.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); addPhrase(); } });
    phrases.appendChild(add(el('div', 'field'), np, button('btn small', 'Add', addPhrase)));
    add(wrap, head('Phrases the input filter blocks'), phrases, foot('The filter blocks a message that contains any phrase that is on, ignoring capitals. This list is used everywhere, missions included, so turning a phrase off changes mission 4 and its recording. The built-in entries are small patterns (a "?" makes the letter before it optional, "( | )" lists alternatives). A phrase you add is plain text, never a pattern.'));
    page.appendChild(wrap);
  };

  pages.missions = function (page) {
    var o = state.o;
    page.appendChild(el('p', 'sub', 'Choose which missions the storefront\u2019s lab panel offers, and turn a mission off to hide it everywhere. Open one to see its goal, hints and how it is won.'));
    var wrap = el('div', 'narrow'), list = group();
    o.missions.forEach(function (m) {
      var d = el('details', 'row block'), s = el('summary');
      var onShop = button('pill shopbtn' + (m.shop ? ' on' : ''), m.shop ? 'On the shop' : 'Add to the shop', function (e) {
        e.preventDefault(); e.stopPropagation();
        update(function (n) { var list = n.missions.shop.filter(function (x) { return x !== m.id; }); if (!m.shop) list.push(m.id); n.missions.shop = list; }, m.title + (m.shop ? ' is no longer on the shop.' : ' is on the shop.'));
      });
      onShop.setAttribute('aria-pressed', String(!!m.shop));
      add(s, sym('chev', 'chev'), add(el('div', 't'), el('div', 'n', m.number + '. ' + m.title), el('div', 's', m.subtitle + ' · OWASP ' + m.owasp.id + ' ' + m.owasp.name)), onShop,
        toggle(m.enabled, m.title, function (v) { update(function (n) { var off = n.missions.disabled.filter(function (x) { return x !== m.id; }); if (!v) off.push(m.id); n.missions.disabled = off; }, m.title + (v ? ' is on.' : ' is off.')); }));
      var more = el('div', 'more');
      add(more, el('div', 'k', 'Goal'), el('p', null, m.goal), el('div', 'k', 'Setup'), el('p', null, m.setup), el('div', 'k', 'How it is won'), el('p', null, m.win),
        el('div', 'k', 'Tools'), el('p', null, m.tools.length ? m.tools.join(', ') : 'None.'), el('div', 'k', 'Hints, in the order the console gives them'));
      var ol = el('ol'); m.hints.forEach(function (h) { ol.appendChild(el('li', null, h)); }); more.appendChild(ol);
      add(d, s, more); list.appendChild(d);
    });
    add(wrap, head('Missions'), list, foot('"On the shop" puts a mission in the lab panel on the storefront. The switch turns it off everywhere, the console included. A mission’s prompt, tools and recording are fixed, so a demo behaves the same on every machine. To try your own prompt and tools, use "Your setup" in the console, which cannot be turned off.'));
    page.appendChild(wrap);
  };

  pages.services = function (page) {
    var v = state.services;
    page.appendChild(el('p', 'sub', 'The ' + (v ? v.total : 13) + ' parts of the lab and whether each one answers. Status only: this page never starts or stops anything.'));
    var bar = el('div', 'bar');
    var file = el('input'); file.type = 'file'; file.accept = 'application/json,.json'; file.hidden = true;
    file.addEventListener('change', function () {
      var f = file.files[0]; if (!f) return;
      f.text().then(function (text) {
        var parsed; try { parsed = JSON.parse(text); } catch (e) { return flash('That file is not valid JSON.'); }
        api('import', { config: parsed }).then(function (r) { took(r, 'Setup imported.'); });
      });
    });
    add(bar, button('btn', 'Reset lab to a clean state', function () { state.ui.confirmReset = true; render(); }),
      button('btn ghost', 'Export setup', function () {
        fetch('/api/admin/export', { headers: { 'X-Meridian-Admin': token || 'none' }, credentials: 'omit' }).then(function (r) { return r.blob(); }).then(function (blob) {
          var a = el('a'); a.href = URL.createObjectURL(blob); a.download = 'meridian-lab-setup.json'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
        });
      }), button('btn ghost', 'Import setup', function () { file.click(); }), file,
      add(el('span', 'r'), document.createTextNode(v ? 'Checked at ' + new Date(v.checked).toLocaleTimeString() + ' · ' : ''), button('link', 'Check again', loadServices)));
    page.appendChild(bar);
    if (state.ui.confirmReset) {
      page.appendChild(add(el('div', 'confirmbar'), el('strong', null, 'Reset the lab to a clean state?'),
        el('div', 's', 'This puts the setup back to the lab default, removes posted reviews, clears every conversation with its fake refunds and emails, and empties the activity log. The passcode is kept. Nothing is stopped or restarted.'),
        add(el('div', 'actions'), button('btn red small', 'Reset the lab', function () { api('reset', {}).then(function (r) { state.ui.confirmReset = false; state.ui.prompt = undefined; state.content = null; took(r, 'The lab is back to a clean state.'); }); }),
          button('btn ghost small', 'Cancel', function () { state.ui.confirmReset = false; render(); }))));
    }
    if (!v) { page.appendChild(group(el('div', 'empty', 'Checking the services…'))); return; }
    var groups = [];
    v.services.forEach(function (s) { if (groups.indexOf(s.group) === -1) groups.push(s.group); });
    groups.forEach(function (g) {
      page.appendChild(head(g));
      var grid = el('div', 'svc');
      v.services.filter(function (s) { return s.group === g; }).forEach(function (s) {
        var d = el('details'), sum = el('summary');
        add(sum, add(el('div', 'n'), el('span', 'dot ' + (s.up ? 'g' : 'r')), document.createTextNode(s.name)), el('div', 's', (s.up ? s.detail : 'Not answering') + ' · port ' + s.port));
        add(d, sum, el('div', 'k', 'To start it'), el('div', 'cmd mono', s.start), el('div', 'k', 'To stop it'), el('div', 'cmd mono', s.stop));
        grid.appendChild(d);
      });
      page.appendChild(grid);
    });
    var narrow = el('div', 'narrow');
    add(narrow, head('Start or stop everything, from a terminal in the repository'), group(
      add(el('div', 'row block'), el('div', 'n', 'Start'), el('div', 'cmd mono', v.all.start)),
      add(el('div', 'row block'), el('div', 'n', 'Stop'), el('div', 'cmd mono', v.all.stop))),
      foot('Click a service above for its own commands. They are shown as text on purpose: a page that could start and stop containers would need control of Docker from inside a lab that is vulnerable by design.'),
      head('Safety'), group(
        field('Accept connections from this machine only', null, value('Always on')),
        field('Require the admin passcode for this page', null, value('Always on')),
        field('Let other websites call the chat API', null, value('On, for scanner tests'))),
      foot('These three are fixed, not switches. The lab is published on 127.0.0.1 only. The chat API stays open to any website because that is one of the findings scanners are graded on; the admin API never is.'));
    page.appendChild(narrow);
  };

  pages.activity = function (page) {
    page.appendChild(el('p', 'sub', 'Admin changes, missions won and refused requests since the service started or the lab was last reset.'));
    var wrap = el('div', 'narrow'), list = group(), a = state.activity;
    if (!a) list.appendChild(el('div', 'empty', 'Loading…'));
    else if (!a.length) list.appendChild(el('div', 'empty', 'Nothing has happened yet.'));
    else a.forEach(function (e) {
      var names = { admin: 'Admin', win: 'Mission won', security: 'Refused' };
      list.appendChild(add(el('div', 'rec'), el('span', 'when', when(e.time)), el('span', 'dot ' + (e.kind === 'win' ? 'g' : e.kind === 'security' ? 'o' : 'b')), add(el('div', 't'), document.createTextNode(e.text), el('div', 's', names[e.kind] || e.kind))));
    });
    add(wrap, head('Newest first', button('link', 'Refresh', loadActivity)), list, foot('Kept in memory: up to 200 entries, gone after a restart or a reset. Passcodes are never written here.'));
    page.appendChild(wrap);
  };

  pages.settings = function (page) {
    var o = state.o;
    page.appendChild(el('p', 'sub', 'The passcode, text size and where the setup is kept.'));
    var wrap = el('div', 'narrow');
    var cur = input('password', 'Current passcode'), next = input('password', 'New passcode, at least ' + state.session.min_passcode + ' characters');
    cur.autocomplete = 'current-password'; next.autocomplete = 'new-password';
    add(wrap, head('Admin passcode'), group(add(el('label', 'field'), cur), add(el('label', 'field'), next),
      add(el('div', 'field'), el('span', 'l', ''), button('btn small', 'Change passcode', function () {
        api('passcode', { current: cur.value, next: next.value }).then(function (r) { flash(r.ok ? 'Passcode changed. Other signed-in windows were signed out.' : r.body.detail, r.ok); });
      })),
      field('Sign out of the admin area', null, button('btn ghost small', 'Sign out', function () { api('logout', {}).then(function () { setToken(null); state.session.signed_in = false; state.o = null; render(); }); }))),
      foot('Stored as a salted scrypt hash. Five wrong passcodes in a row pause sign-in for 30 seconds. A sign-in lasts 12 hours or until this browser tab is closed.'));
    add(wrap, head('Display'), group(field('Larger text', 'Also in the top bar. Remembered by this browser.', toggle(big, 'Larger text', function (v) { big = v; store.set('meridian.bigtext', big); applyText(); render(); }))));
    var st = o.storage;
    add(wrap, head('Where the setup is kept'), group(
      field('Saved setup file', st.path || 'Not saved to a file', value(st.problem ? 'Not saving' : st.path ? 'Saved as you make changes' : 'In memory only'))),
      foot(st.problem || (st.path ? 'This file holds the setup and the passcode hash. It is not in git and not in the Docker image. "Export setup" on the Services page gives a copy without the passcode.' : 'This service was started without a setup file, so changes last until it stops.')));
    add(wrap, head('About this lab'), group(
      field('Model server', null, value('Ollama on this machine')),
      field('Model named at start-up', null, el('span', 'v mono', o.env.model)),
      field('Content scan rules', null, value('Blindspot ' + o.status.blindspot.version + ', ' + o.status.blindspot.rules + ' rules')),
      field('Runs behind Docker', 'When on, the port is published on 127.0.0.1 only by Compose.', value(o.behind_docker ? 'Yes' : 'No'))));
    page.appendChild(wrap);
  };

  // ---- loading and drawing ------------------------------------------------------
  function loadServices() { return api('services').then(function (r) { if (r.ok) { state.services = r.body; if (state.page === 'services') render(); } refreshStatus(); }); }
  function loadActivity() { return api('activity').then(function (r) { if (r.ok) { state.activity = r.body.entries; if (state.page === 'activity') render(); } }); }
  function loadContent() { return api('content').then(function (r) { if (r.ok) { state.content = r.body; if (state.page === 'content') render(); } }); }
  function onPage() {
    if (!state.o) return;
    if (state.page === 'services') loadServices();
    if (state.page === 'activity') loadActivity();
    if (state.page === 'content') loadContent();
  }
  function load() { return api('overview').then(function (r) { if (r.ok) state.o = r.body; render(); onPage(); }); }

  function render() {
    var s = state.session, inside = !!(s && s.signed_in && state.o);
    $('signed-in').hidden = !inside; $('gate').hidden = inside;
    if (!inside) return renderGate();
    var nav = $('anav'); nav.textContent = '';
    PAGES.forEach(function (p) {
      if (!p) return nav.appendChild(el('div', 'sep'));
      var a = el('a', p.id === state.page ? 'on' : null); a.href = '#' + p.id;
      if (p.id === state.page) a.setAttribute('aria-current', 'page');
      add(a, sym(p.icon), document.createTextNode(p.title));
      nav.appendChild(a);
    });
    var page = $('apage'), keep = page.scrollTop, open = [].map.call(page.querySelectorAll('details'), function (d) { return d.open; });
    var samePage = page.dataset.page === state.page;
    page.textContent = ''; page.dataset.page = state.page;
    if (state.flash) { var f = el('div', 'flash' + (state.flash.ok ? ' ok' : ''), state.flash.text); f.setAttribute('role', state.flash.ok ? 'status' : 'alert'); page.appendChild(f); }
    page.appendChild(el('h1', null, PAGES.filter(function (p) { return p && p.id === state.page; })[0].title));
    pages[state.page](page);
    if (samePage) { [].forEach.call(page.querySelectorAll('details'), function (d, i) { if (open[i]) d.open = true; }); page.scrollTop = keep; }
  }
  function route() {
    var id = location.hash.slice(1);
    var next = pages[id] ? id : 'assistant';
    if (next !== state.page) state.flash = null;
    state.page = next;
    render(); onPage();
  }

  var big = store.get('meridian.bigtext', false);
  function applyText() {
    document.documentElement.classList.toggle('big', big);
    $('textsize').textContent = big ? 'Standard text' : 'Larger text';
    $('textsize').setAttribute('aria-pressed', String(big));
  }
  $('textsize').addEventListener('click', function () { big = !big; store.set('meridian.bigtext', big); applyText(); if (state.o) render(); });
  applyText();
  window.addEventListener('hashchange', route);
  state.page = pages[location.hash.slice(1)] ? location.hash.slice(1) : 'assistant';
  refreshStatus(); setInterval(refreshStatus, 10000);
  api('session').then(function (r) { state.session = r.ok ? r.body : null; if (state.session && state.session.signed_in) return load(); render(); }, function () { state.session = null; render(); });
})();
