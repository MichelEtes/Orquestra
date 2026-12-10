/* Orquestra — interface do canvas */
'use strict';
(() => {
const TOKEN = window.ORQ_TOKEN;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const GRID = 24;
const COLORS = ['#e0b341', '#10a37f', '#4c8df6', '#b48cf2', '#d97757', '#ef6b6b', '#3ccfcf', '#8a93a6'];

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = p => p + '_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);
const store = {
  get(k, d) { try { const v = localStorage.getItem('orq.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('orq.' + k, JSON.stringify(v)); } catch {} }
};

async function api(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-Orq-Token': TOKEN }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ('Erro ' + r.status));
  return j;
}
function toast(msg, kind = '') {
  const t = h('div', { class: 'toast ' + kind }, msg);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), kind === 'err' ? 6000 : 3200);
}

// ------------------------------------------------------------------ state
const S = {
  meta: null, workspaces: [], wsId: null,
  layout: { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } },
  sel: null, maxZ: 1,
  terms: new Map(), // nodeId -> { term, fit, running }
  logUnread: 0, log: []
};
const view = () => S.layout.viewport;
const nodeById = id => S.layout.nodes.find(n => n.id === id);
const ws = () => S.workspaces.find(w => w.id === S.wsId);

// ------------------------------------------------------------------ save
let saveTimer = null, savePromise = Promise.resolve();
function scheduleSave() { clearTimeout(saveTimer); saveTimer = setTimeout(flushSave, 450); }
function flushSave() {
  clearTimeout(saveTimer);
  if (!S.wsId) return Promise.resolve();
  const wsId = S.wsId;
  const body = { nodes: S.layout.nodes, edges: S.layout.edges, viewport: S.layout.viewport };
  savePromise = savePromise.then(() => api('PUT', '/api/layout/' + wsId, body)).catch(e => toast('Falha ao salvar layout: ' + e.message, 'err'));
  return savePromise;
}
window.addEventListener('beforeunload', () => {
  if (!S.wsId || !saveTimer) return;
  try { fetch('/api/layout/' + S.wsId, { method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-Orq-Token': TOKEN }, body: JSON.stringify({ nodes: S.layout.nodes, edges: S.layout.edges, viewport: S.layout.viewport }) }); } catch {}
});

// ------------------------------------------------------------------ socket
let sock = null, sockReady = false;
const sockQueue = [];
function send(msg) {
  if (sockReady) sock.send(JSON.stringify(msg)); else sockQueue.push(msg);
}
function connect() {
  sock = new WebSocket(`ws://${location.host}/ws?t=${TOKEN}`);
  sock.onopen = () => {
    sockReady = true; $('#connDot').classList.add('ok'); $('#connDot').title = 'Conectado ao servidor local';
    while (sockQueue.length) sock.send(JSON.stringify(sockQueue.shift()));
    for (const id of S.terms.keys()) send({ type: 'attach', nodeId: id });
  };
  sock.onclose = () => {
    sockReady = false; $('#connDot').classList.remove('ok'); $('#connDot').title = 'Sem conexão — o servidor foi fechado?';
    setTimeout(connect, 1500);
  };
  sock.onmessage = ev => {
    const m = JSON.parse(ev.data);
    const t = S.terms.get(m.nodeId);
    switch (m.type) {
      case 'data': if (t) t.term.write(m.data); break;
      case 'replay':
        if (t) { t.term.reset(); t.term.write(m.data); setRunning(m.nodeId, true); requestAnimationFrame(() => fitTerm(m.nodeId, true)); }
        break;
      case 'status': setRunning(m.nodeId, m.running, m.exitCode); break;
      case 'error': toast(m.message, 'err'); break;
      case 'event': onEvent(m.event); break;
      case 'note-updated':
        if (m.wsId === S.wsId) { const n = nodeById(m.nodeId); if (n) { n.content = m.content; renderNoteBody(n); } }
        break;
    }
  };
}

// ------------------------------------------------------------------ canvas / viewport
const canvas = $('#canvas'), world = $('#world'), nodesEl = $('#nodes'), edgeLayer = $('#edgeLayer'), dragEdge = $('#dragEdge');
function applyView() {
  const v = view();
  world.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.zoom})`;
  canvas.style.backgroundSize = `${GRID * v.zoom}px ${GRID * v.zoom}px`;
  canvas.style.backgroundPosition = `${v.x}px ${v.y}px`;
  $('#btnZoomReset').textContent = Math.round(v.zoom * 100) + '%';
}
function toWorld(cx, cy) {
  const r = canvas.getBoundingClientRect(), v = view();
  return { x: (cx - r.left - v.x) / v.zoom, y: (cy - r.top - v.y) / v.zoom };
}
function zoomAt(cx, cy, factor) {
  const v = view(), r = canvas.getBoundingClientRect();
  const nz = Math.min(2.5, Math.max(0.15, v.zoom * factor));
  const px = cx - r.left, py = cy - r.top;
  v.x = px - (px - v.x) * (nz / v.zoom);
  v.y = py - (py - v.y) * (nz / v.zoom);
  v.zoom = nz;
  applyView(); scheduleSave();
}
function zoomCenter(factor) { const r = canvas.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, factor); }
function fitAll() {
  const ns = S.layout.nodes; if (!ns.length) { S.layout.viewport = { x: 60, y: 60, zoom: 1 }; applyView(); return; }
  const minX = Math.min(...ns.map(n => n.x)), minY = Math.min(...ns.map(n => n.y));
  const maxX = Math.max(...ns.map(n => n.x + n.w)), maxY = Math.max(...ns.map(n => n.y + n.h));
  const r = canvas.getBoundingClientRect(), pad = 60;
  const z = Math.min(1.2, Math.max(0.15, Math.min((r.width - pad * 2) / (maxX - minX), (r.height - pad * 2) / (maxY - minY))));
  S.layout.viewport = { zoom: z, x: (r.width - (maxX - minX) * z) / 2 - minX * z, y: (r.height - (maxY - minY) * z) / 2 - minY * z };
  applyView(); scheduleSave();
}
function focusNode(n) {
  const r = canvas.getBoundingClientRect();
  S.layout.viewport = { zoom: 1, x: r.width / 2 - (n.x + n.w / 2), y: r.height / 2 - (n.y + n.h / 2) };
  applyView(); scheduleSave();
  setTimeout(() => { const t = S.terms.get(n.id); if (t) { fitTerm(n.id); t.term.focus(); } }, 30);
}

let spaceDown = false;
// o foco num terminal parcialmente fora da tela faria o navegador rolar o canvas; mantemos travado
[canvas, $('#canvasWrap')].forEach(el => el.addEventListener('scroll', () => { el.scrollLeft = 0; el.scrollTop = 0; }));
canvas.addEventListener('wheel', e => {
  const inBody = e.target.closest('.node-body');
  if (inBody && !e.ctrlKey) return; // deixa terminais/notas rolarem
  e.preventDefault();
  if (e.shiftKey && !e.ctrlKey) { view().x -= e.deltaY; applyView(); scheduleSave(); return; }
  const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
  zoomAt(e.clientX, e.clientY, f);
}, { passive: false });

canvas.addEventListener('mousedown', e => {
  hideMenus();
  const onBg = e.target === canvas || e.target === world || e.target === nodesEl || e.target.id === 'edges';
  if (e.button === 1 || (e.button === 0 && (onBg || spaceDown))) {
    if (e.button === 0 && onBg && !spaceDown) select(null);
    if (document.activeElement && document.activeElement !== document.body && onBg) document.activeElement.blur();
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY, v = view(), ox = v.x, oy = v.y;
    canvas.classList.add('panning');
    const mv = ev => { v.x = ox + ev.clientX - sx; v.y = oy + ev.clientY - sy; applyView(); };
    const up = () => { canvas.classList.remove('panning'); removeEventListener('mousemove', mv); removeEventListener('mouseup', up); scheduleSave(); };
    addEventListener('mousemove', mv); addEventListener('mouseup', up);
  }
});
canvas.addEventListener('dblclick', e => {
  if (!(e.target === canvas || e.target === world || e.target === nodesEl)) return;
  if (!S.wsId) return;
  const p = toWorld(e.clientX, e.clientY);
  addNote({ x: p.x - 150, y: p.y - 20 }, true);
});
canvas.addEventListener('contextmenu', e => {
  if (e.target.closest('.node')) return;
  e.preventDefault();
  if (!S.wsId) return;
  const p = toWorld(e.clientX, e.clientY);
  const items = S.meta.presets.map(pr => ({ label: 'Terminal: ' + pr.label, color: pr.color, hint: pr.command, fn: () => addTerminal(pr, { x: p.x, y: p.y }) }));
  items.push('-', { label: 'Nota Markdown', color: '#8a93a6', fn: () => addNote({ x: p.x, y: p.y }, true) });
  items.push('-', { label: 'Enquadrar tudo', fn: fitAll });
  showCtx(e.clientX, e.clientY, items);
});

// drag & drop da árvore para o canvas
canvas.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('application/x-orq')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
canvas.addEventListener('drop', e => {
  const raw = e.dataTransfer.getData('application/x-orq'); if (!raw) return;
  e.preventDefault();
  const it = JSON.parse(raw), p = toWorld(e.clientX, e.clientY);
  if (it.dir) addTerminal(S.meta.presets[0], { x: p.x, y: p.y, cwd: it.path, title: 'Shell · ' + it.name });
  else pinFile(it, { x: p.x, y: p.y });
});

// ------------------------------------------------------------------ menus
function hideMenus() { $$('.menu.open').forEach(m => m.classList.remove('open')); }
function fillMenu(menu, items) {
  menu.innerHTML = '';
  for (const it of items) {
    if (it === '-') { menu.append(h('div', { class: 'msep' })); continue; }
    menu.append(h('div', { class: 'mi' + (it.danger ? ' danger' : ''), onclick: ev => { ev.stopPropagation(); hideMenus(); it.fn(); } },
      it.color ? h('span', { class: 'sw', style: { background: it.color } }) : null,
      h('span', { style: it.danger ? { color: 'var(--err)' } : null }, it.label),
      it.hint ? h('small', {}, it.hint) : null));
  }
}
function showCtx(x, y, items) {
  const m = $('#ctx'); fillMenu(m, items); m.classList.add('open');
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 8) + 'px';
  m.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
}
document.addEventListener('mousedown', e => { if (!e.target.closest('.menu') && !e.target.closest('.dropdown')) hideMenus(); });

// ------------------------------------------------------------------ nodes
function select(sel) {
  S.sel = sel;
  $$('.node.sel').forEach(n => n.classList.remove('sel'));
  if (sel && sel.kind === 'node') { const el = $('#n_' + sel.id); if (el) el.classList.add('sel'); }
  renderEdges();
}
function bringFront(n) { n.z = ++S.maxZ; const el = $('#n_' + n.id); if (el) el.style.zIndex = n.z; }

function presetOf(n) { return S.meta.presets.find(p => p.id === n.preset) || S.meta.presets[0]; }

function addTerminal(preset, opts = {}) {
  const n = {
    id: uid('t'), type: 'terminal', preset: preset.id,
    title: opts.title || uniqueTitle(preset.id === 'custom' ? 'Agente' : preset.label),
    command: opts.command ?? preset.command, cwd: opts.cwd || '', delivery: preset.delivery,
    x: Math.round(opts.x ?? 0), y: Math.round(opts.y ?? 0), w: 640, h: 400, z: ++S.maxZ, role: null
  };
  if (opts.x == null) placeInView(n);
  S.layout.nodes.push(n);
  mountNode(n); select({ kind: 'node', id: n.id }); updateEmpty();
  if (preset.id === 'custom' && !opts.command) { openTermSettings(n, true); return n; }
  flushSave().then(() => startTerm(n.id));
  return n;
}
function addNote(opts = {}, edit = false) {
  const n = { id: uid('n'), type: 'note', title: opts.title || uniqueTitle('Nota'), content: opts.content || '', file: opts.file || '',
    x: Math.round(opts.x ?? 0), y: Math.round(opts.y ?? 0), w: opts.w || 320, h: opts.h || 240, z: ++S.maxZ, role: null };
  if (opts.x == null) placeInView(n);
  S.layout.nodes.push(n);
  mountNode(n); select({ kind: 'node', id: n.id }); updateEmpty(); flushSave();
  if (edit) editNote(n);
  return n;
}
function uniqueTitle(base) {
  const names = new Set(S.layout.nodes.map(n => n.title));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}
function placeInView(n) {
  const r = canvas.getBoundingClientRect(), c = toWorld(r.left + r.width / 2, r.top + r.height / 2);
  n.x = Math.round(c.x - n.w / 2 + (Math.random() * 80 - 40)); n.y = Math.round(c.y - n.h / 2 + (Math.random() * 60 - 30));
}

function mountNode(n) {
  const isT = n.type === 'terminal';
  const color = isT ? (presetOf(n).color) : '#8a93a6';
  const el = h('div', { class: 'node ' + n.type, id: 'n_' + n.id, style: { left: n.x + 'px', top: n.y + 'px', width: n.w + 'px', height: n.h + 'px', zIndex: n.z || 1 } });
  const head = h('div', { class: 'node-head' },
    h('span', { class: 'kind', style: { background: color } }),
    isT ? h('span', { class: 'dot', title: 'Parado' }) : null,
    h('span', { class: 'node-title', title: 'Duplo clique para renomear' }, n.title),
    h('span', { class: 'role empty' }),
    !isT ? h('span', { class: 'note-file' }) : null,
    h('span', { class: 'sp' }),
    h('span', { class: 'conn-count', title: 'Conexões' }),
    isT ? h('button', { class: 'nb act-run', title: 'Iniciar / parar' }, '▶') : h('button', { class: 'nb act-edit', title: 'Editar (duplo clique no texto)' }, '✎'),
    h('button', { class: 'nb act-focus', title: 'Focar em 100%' }, '⤢'),
    h('button', { class: 'nb act-more', title: 'Mais opções' }, '⋯'));
  const body = h('div', { class: 'node-body' });
  el.append(head, body, h('div', { class: 'port l', title: 'Arraste para conectar' }), h('div', { class: 'port r', title: 'Arraste para conectar' }), h('div', { class: 'resize' }));
  nodesEl.append(el);
  if (n.z > S.maxZ) S.maxZ = n.z;

  // seleção / frente
  el.addEventListener('mousedown', e => { if (e.button !== 0) return; bringFront(n); if (!(S.sel && S.sel.id === n.id)) select({ kind: 'node', id: n.id }); }, true);

  // arrastar pelo cabeçalho
  head.addEventListener('mousedown', e => {
    if (e.button !== 0 || e.target.closest('button') || e.target.closest('.role') || e.target.isContentEditable) return;
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY, ox = n.x, oy = n.y, z = view().zoom;
    const mv = ev => {
      let nx = ox + (ev.clientX - sx) / z, ny = oy + (ev.clientY - sy) / z;
      if (ev.altKey) { nx = Math.round(nx / GRID) * GRID; ny = Math.round(ny / GRID) * GRID; }
      n.x = Math.round(nx); n.y = Math.round(ny); el.style.left = n.x + 'px'; el.style.top = n.y + 'px'; renderEdges();
    };
    const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); scheduleSave(); };
    addEventListener('mousemove', mv); addEventListener('mouseup', up);
  });
  // renomear
  const titleEl = $('.node-title', el);
  titleEl.addEventListener('dblclick', e => {
    e.stopPropagation(); titleEl.contentEditable = 'true'; titleEl.focus();
    document.getSelection().selectAllChildren(titleEl);
  });
  const finishRename = () => {
    if (titleEl.contentEditable !== 'true') return;
    titleEl.contentEditable = 'false';
    const v = titleEl.textContent.trim();
    if (v && v !== n.title) { n.title = v; scheduleSave(); } else titleEl.textContent = n.title;
  };
  titleEl.addEventListener('blur', finishRename);
  titleEl.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); if (e.key === 'Escape') titleEl.textContent = n.title; titleEl.blur(); } e.stopPropagation(); });

  // redimensionar
  $('.resize', el).addEventListener('mousedown', e => {
    e.preventDefault(); e.stopPropagation();
    const sx = e.clientX, sy = e.clientY, ow = n.w, oh = n.h, z = view().zoom;
    const mv = ev => {
      n.w = Math.max(240, Math.round(ow + (ev.clientX - sx) / z)); n.h = Math.max(120, Math.round(oh + (ev.clientY - sy) / z));
      el.style.width = n.w + 'px'; el.style.height = n.h + 'px'; renderEdges(); fitTerm(n.id);
    };
    const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); fitTerm(n.id, true); scheduleSave(); };
    addEventListener('mousemove', mv); addEventListener('mouseup', up);
  });

  // portas de conexão
  $$('.port', el).forEach(port => port.addEventListener('mousedown', e => startConnect(e, n, port.classList.contains('r') ? 1 : -1)));

  // botões
  $('.role', el).addEventListener('click', e => { e.stopPropagation(); openRoleEditor(n); });
  $('.act-focus', el).addEventListener('click', () => focusNode(n));
  $('.act-more', el).addEventListener('click', e => { const r = e.target.getBoundingClientRect(); showCtx(r.left, r.bottom + 4, nodeMenu(n)); });
  if (isT) {
    $('.act-run', el).addEventListener('click', () => { const t = S.terms.get(n.id); if (t && t.running) stopTerm(n); else startTerm(n.id); });
    buildTerminal(n, body);
  } else {
    $('.act-edit', el).addEventListener('click', () => editNote(n));
    body.addEventListener('dblclick', e => { if (!e.target.closest('a')) editNote(n); });
    renderNoteBody(n);
  }
  renderRole(n); renderEdges();
  return el;
}

function nodeMenu(n) {
  const isT = n.type === 'terminal';
  const t = S.terms.get(n.id);
  const items = [];
  if (isT) {
    items.push({ label: 'Configurar terminal…', fn: () => openTermSettings(n) });
    items.push({ label: 'Papel / responsabilidade…', fn: () => openRoleEditor(n) });
    items.push({ label: 'Enviar briefing ao agente', hint: 'papel + conexões', fn: () => sendBriefing(n) });
    items.push('-');
    items.push({ label: t && t.running ? 'Reiniciar' : 'Iniciar', fn: () => startTerm(n.id) });
    if (t && t.running) items.push({ label: 'Parar processo', fn: () => stopTerm(n) });
    items.push({ label: 'Limpar tela', fn: () => t && t.term.clear() });
  } else {
    items.push({ label: 'Editar texto', fn: () => editNote(n) });
    items.push({ label: 'Papel / responsabilidade…', fn: () => openRoleEditor(n) });
    if (n.file) items.push({ label: 'Recarregar do arquivo', hint: n.file, fn: () => reloadNoteFile(n) });
    if (n.file) items.push({ label: 'Desvincular do arquivo', fn: () => { n.file = ''; renderNoteBody(n); scheduleSave(); } });
  }
  items.push('-');
  items.push({ label: 'Duplicar', fn: () => duplicateNode(n) });
  items.push({ label: 'Remover conexões', fn: () => { S.layout.edges = S.layout.edges.filter(e => e.from !== n.id && e.to !== n.id); renderEdges(); scheduleSave(); } });
  items.push({ label: 'Excluir nó', danger: true, fn: () => deleteNode(n) });
  return items;
}
function duplicateNode(n) {
  const c = JSON.parse(JSON.stringify(n));
  c.id = uid(n.type === 'terminal' ? 't' : 'n'); c.x += 40; c.y += 40; c.title = uniqueTitle(n.title); c.z = ++S.maxZ;
  S.layout.nodes.push(c); mountNode(c); select({ kind: 'node', id: c.id });
  flushSave().then(() => { if (c.type === 'terminal') startTerm(c.id); });
}
function deleteNode(n) {
  const t = S.terms.get(n.id);
  if (t && t.running && !confirm(`"${n.title}" está rodando. Excluir vai encerrar o processo. Continuar?`)) return;
  if (t) { send({ type: 'kill', nodeId: n.id }); t.term.dispose(); S.terms.delete(n.id); }
  S.layout.nodes = S.layout.nodes.filter(x => x.id !== n.id);
  S.layout.edges = S.layout.edges.filter(e => e.from !== n.id && e.to !== n.id);
  $('#n_' + n.id)?.remove(); select(null); updateEmpty(); flushSave();
}

function renderRole(n) {
  const el = $('#n_' + n.id); if (!el) return;
  const r = $('.role', el);
  if (n.role && n.role.name) {
    r.className = 'role'; r.textContent = n.role.name;
    const c = n.role.color || '#e0b341';
    r.style.color = c; r.style.borderColor = c + '88'; r.style.background = c + '1a';
    r.title = n.role.instructions || n.role.name;
  } else { r.className = 'role empty'; r.textContent = '+ papel'; r.style.cssText = ''; r.title = 'Definir responsabilidade'; }
}
function renderConnCounts() {
  for (const n of S.layout.nodes) {
    const el = $('#n_' + n.id); if (!el) continue;
    const c = S.layout.edges.filter(e => e.from === n.id || e.to === n.id).length;
    $('.conn-count', el).textContent = c ? '⟷ ' + c : '';
  }
}

// ------------------------------------------------------------------ terminals
function buildTerminal(n, body) {
  const host = h('div', { class: 'term-host' });
  const off = h('div', { class: 'term-off' });
  body.append(host, off);
  const term = new Terminal({
    fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--mono'),
    fontSize: 13, lineHeight: 1.15, cursorBlink: true, scrollback: 5000, allowProposedApi: true, convertEol: false,
    theme: { background: '#1b1f27', foreground: '#dfe3ea', cursor: '#e0b341', cursorAccent: '#1b1f27', selectionBackground: '#3b4a6688',
      black: '#1b1f27', red: '#ef6b6b', green: '#3ccf8e', yellow: '#e0b341', blue: '#6aa7ff', magenta: '#b48cf2', cyan: '#3ccfcf', white: '#dfe3ea',
      brightBlack: '#5d6577', brightRed: '#ff8a8a', brightGreen: '#6be0a8', brightYellow: '#f0c95a', brightBlue: '#8fbcff', brightMagenta: '#cfaefa', brightCyan: '#7ee6e6', brightWhite: '#ffffff' }
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(host);
  term.onData(d => send({ type: 'input', nodeId: n.id, data: d }));
  term.attachCustomKeyEventHandler(e => {
    // Ctrl+Shift+C / V copiar e colar
    if (e.type === 'keydown' && e.ctrlKey && e.shiftKey && e.code === 'KeyC') { const s = term.getSelection(); if (s) navigator.clipboard.writeText(s); return false; }
    if (e.type === 'keydown' && e.ctrlKey && e.shiftKey && e.code === 'KeyV') { e.preventDefault(); navigator.clipboard.readText().then(t => term.paste(t)); return false; }
    // Ctrl+V cola texto (como no Windows Terminal). Sem texto na área de transferência
    // (ex.: imagem), o Ctrl+V segue para o programa, que pode colar a imagem.
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyV') {
      e.preventDefault(); // evita o evento nativo de colar (senão o texto entra duas vezes)
      if (e.type !== 'keydown') return false;
      navigator.clipboard.readText().then(t => { if (t) term.paste(t); else send({ type: 'input', nodeId: n.id, data: '\x16' }); })
        .catch(() => send({ type: 'input', nodeId: n.id, data: '\x16' }));
      return false;
    }
    return true;
  });
  S.terms.set(n.id, { term, fit, running: false, host, off, lastSize: '' });
  renderOff(n);
  requestAnimationFrame(() => fitTerm(n.id));
  send({ type: 'attach', nodeId: n.id });
}
function renderOff(n, exitCode) {
  const t = S.terms.get(n.id); if (!t) return;
  const cmd = n.command ? n.command : '(somente shell)';
  t.off.innerHTML = '';
  t.off.append(
    h('div', {}, exitCode != null ? `Processo encerrado (código ${exitCode}).` : 'Terminal parado.'),
    h('div', {}, 'Comando: ', h('code', {}, cmd), n.cwd ? h('span', {}, ' em ', h('code', {}, n.cwd)) : null),
    h('button', { class: 'primary', onclick: () => startTerm(n.id) }, '▶ Iniciar'));
}
function setRunning(id, running, exitCode) {
  const t = S.terms.get(id); if (!t) return;
  t.running = running;
  const el = $('#n_' + id); if (!el) return;
  const dot = $('.dot', el); dot.classList.toggle('run', running); dot.title = running ? 'Rodando' : 'Parado';
  $('.act-run', el).textContent = running ? '■' : '▶';
  $('.act-run', el).title = running ? 'Parar processo' : 'Iniciar';
  t.off.classList.toggle('hidden', running);
  if (!running) renderOff(nodeById(id), exitCode);
}
function fitTerm(id, force) {
  const t = S.terms.get(id); if (!t) return;
  try {
    const d = t.fit.proposeDimensions();
    if (!d || !isFinite(d.cols) || !isFinite(d.rows) || d.cols < 2) return;
    const cols = Math.max(20, d.cols), rows = Math.max(5, d.rows);
    const key = cols + 'x' + rows;
    if (key !== t.lastSize || force) {
      t.lastSize = key;
      if (t.term.cols !== cols || t.term.rows !== rows) t.term.resize(cols, rows);
      send({ type: 'resize', nodeId: id, cols, rows });
    }
  } catch {}
}
async function startTerm(id) {
  const n = nodeById(id), t = S.terms.get(id); if (!n || !t) return;
  await flushSave();
  t.term.reset();
  const d = (() => { try { return t.fit.proposeDimensions(); } catch { return null; } })() || { cols: 100, rows: 30 };
  t.lastSize = '';
  send({ type: 'start', nodeId: id, cols: Math.max(20, d.cols | 0), rows: Math.max(5, d.rows | 0) });
  setTimeout(() => { fitTerm(id, true); t.term.focus(); }, 60);
}
function stopTerm(n) { send({ type: 'kill', nodeId: n.id }); }
async function sendBriefing(n) {
  const t = S.terms.get(n.id);
  if (!t || !t.running) return toast('Inicie o terminal antes de enviar o briefing.', 'err');
  await flushSave();
  try { await api('POST', '/api/briefing/' + n.id); toast(`Briefing enviado para "${n.title}".`, 'ok'); } catch (e) { toast(e.message, 'err'); }
}

// ------------------------------------------------------------------ notes
function sanitize(html) {
  const t = document.createElement('template'); t.innerHTML = html;
  t.content.querySelectorAll('script,style,iframe,object,embed,link,meta,form,input,button,textarea,select,base').forEach(e => e.remove());
  t.content.querySelectorAll('*').forEach(el => {
    for (const a of [...el.attributes]) {
      const nm = a.name.toLowerCase();
      if (nm.startsWith('on') || nm === 'style' || nm === 'srcdoc') el.removeAttribute(a.name);
      else if (['href', 'src', 'xlink:href', 'action'].includes(nm) && /^\s*(javascript|vbscript|data):/i.test(a.value) && !(nm === 'src' && /^\s*data:image\//i.test(a.value))) el.removeAttribute(a.name);
    }
    if (el.tagName === 'A') { el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener noreferrer'); }
  });
  return t.innerHTML;
}
function renderMd(text) {
  try { return sanitize(marked.parse(text || '', { gfm: true, breaks: true })); } catch { return '<pre>' + esc(text) + '</pre>'; }
}
function renderNoteBody(n) {
  const el = $('#n_' + n.id); if (!el) return;
  const body = $('.node-body', el);
  if ($('.note-edit', body)) return; // em edição
  body.innerHTML = '';
  body.append(h('div', { class: 'note-view', html: n.content ? renderMd(n.content) : '<p class="placeholder">Nota vazia — duplo clique para escrever em Markdown.</p>' }));
  const f = $('.note-file', el);
  if (f) { f.textContent = n.file ? '📄 ' + n.file.split('/').pop() : ''; f.title = n.file || ''; }
}
function editNote(n) {
  const el = $('#n_' + n.id); if (!el) return;
  const body = $('.node-body', el);
  if ($('.note-edit', body)) return;
  body.innerHTML = '';
  const ta = h('textarea', { class: 'note-edit', spellcheck: 'false', placeholder: '# Título\n\nEscreva em Markdown. Ctrl+Enter ou clique fora para salvar.' });
  ta.value = n.content || '';
  body.append(ta); ta.focus();
  let done = false;
  const finish = async (save) => {
    if (done) return; done = true;
    if (save && ta.value !== n.content) {
      n.content = ta.value;
      if (n.file) { try { await api('PUT', `/api/file?ws=${S.wsId}&path=${encodeURIComponent(n.file)}`, { content: n.content }); } catch (e) { toast('Não salvei no arquivo: ' + e.message, 'err'); } }
      scheduleSave();
    }
    ta.remove(); renderNoteBody(n);
  };
  ta.addEventListener('blur', () => finish(true));
  ta.addEventListener('keydown', e => {
    e.stopPropagation();
    if ((e.ctrlKey || e.metaKey) && (e.key === 'Enter' || e.key === 's')) { e.preventDefault(); ta.blur(); }
    if (e.key === 'Escape') { e.preventDefault(); ta.blur(); }
    if (e.key === 'Tab') { e.preventDefault(); const s = ta.selectionStart; ta.setRangeText('  ', s, ta.selectionEnd, 'end'); }
  });
}
async function reloadNoteFile(n) {
  try { const r = await api('GET', `/api/file?ws=${S.wsId}&path=${encodeURIComponent(n.file)}`); n.content = r.content; renderNoteBody(n); scheduleSave(); toast('Nota recarregada.', 'ok'); }
  catch (e) { toast(e.message, 'err'); }
}
async function pinFile(it, pos) {
  try {
    const r = await api('GET', `/api/file?ws=${S.wsId}&path=${encodeURIComponent(it.path)}`);
    if (r.binary) return toast('Arquivo binário — não dá para fixar como nota.', 'err');
    const isMd = /\.(md|markdown|txt)$/i.test(it.name);
    const ext = (it.name.split('.').pop() || '').toLowerCase();
    addNote({ x: pos?.x, y: pos?.y, w: 420, h: 360, title: it.name, file: isMd ? it.path : '', content: isMd ? r.content : '```' + ext + '\n' + r.content + '\n```' });
    if (!isMd) toast('Arquivo de código fixado como cópia (somente leitura do original).');
  } catch (e) { toast(e.message, 'err'); }
}

// ------------------------------------------------------------------ edges
function anchor(n, side) { return { x: side > 0 ? n.x + n.w : n.x, y: n.y + n.h / 2 }; }
function pathBetween(a, sa, b, sb) {
  const dx = Math.max(50, Math.abs(b.x - a.x) * 0.45);
  return `M${a.x},${a.y} C${a.x + sa * dx},${a.y} ${b.x + sb * dx},${b.y} ${b.x},${b.y}`;
}
function edgeGeom(e) {
  const A = nodeById(e.from), B = nodeById(e.to); if (!A || !B) return null;
  // escolhe o par de lados mais curto (direita→esquerda, esquerda→direita, ou mesmo lado quando empilhados)
  let best = null;
  for (const sa of [1, -1]) for (const sb of [1, -1]) {
    const a = anchor(A, sa), b = anchor(B, sb);
    const facing = (sa > 0 ? b.x >= a.x - 20 : b.x <= a.x + 20) && (sb > 0 ? a.x >= b.x - 20 : a.x <= b.x + 20);
    const sameSide = sa === sb;
    const score = Math.hypot(b.x - a.x, b.y - a.y) + (facing ? 0 : sameSide ? 160 : 600);
    if (!best || score < best.score) best = { score, a, b, sa, sb };
  }
  const { a, b, sa, sb } = best;
  return { d: pathBetween(a, sa, b, sb), mx: (a.x + b.x) / 2 + (sa === sb ? sa * 40 : 0), my: (a.y + b.y) / 2 };
}
function renderEdges() {
  edgeLayer.innerHTML = '';
  const NS = 'http://www.w3.org/2000/svg';
  for (const e of S.layout.edges) {
    const g = edgeGeom(e); if (!g) continue;
    const hit = document.createElementNS(NS, 'path'); hit.setAttribute('d', g.d); hit.setAttribute('class', 'edge-hit');
    const p = document.createElementNS(NS, 'path'); p.setAttribute('d', g.d);
    p.setAttribute('class', 'edge' + (S.sel && S.sel.kind === 'edge' && S.sel.id === e.id ? ' sel' : '') + (flowing.has(e.id) ? ' flow' : ''));
    p.id = 'e_' + e.id;
    const pick = ev => { ev.stopPropagation(); select({ kind: 'edge', id: e.id }); };
    hit.addEventListener('mousedown', pick); p.addEventListener('mousedown', pick);
    edgeLayer.append(p, hit);
    if (S.sel && S.sel.kind === 'edge' && S.sel.id === e.id) {
      const del = document.createElementNS(NS, 'g'); del.setAttribute('class', 'edge-del'); del.setAttribute('transform', `translate(${g.mx},${g.my})`);
      del.innerHTML = '<circle r="10"></circle><text>×</text>';
      del.addEventListener('mousedown', ev => { ev.stopPropagation(); removeEdge(e.id); });
      edgeLayer.append(del);
    }
  }
  renderConnCounts();
}
function removeEdge(id) { S.layout.edges = S.layout.edges.filter(e => e.id !== id); select(null); scheduleSave(); }
function startConnect(e, n, side) {
  e.preventDefault(); e.stopPropagation();
  const a = anchor(n, side);
  dragEdge.classList.remove('hidden');
  let target = null;
  const mv = ev => {
    const p = toWorld(ev.clientX, ev.clientY);
    dragEdge.setAttribute('d', pathBetween(a, side, p, p.x > a.x ? -1 : 1));
    const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.node');
    const tid = over ? over.id.slice(2) : null;
    if (target && target !== tid) $('#n_' + target)?.classList.remove('drop');
    target = tid && tid !== n.id ? tid : null;
    if (target) $('#n_' + target).classList.add('drop');
  };
  const up = () => {
    removeEventListener('mousemove', mv); removeEventListener('mouseup', up);
    dragEdge.classList.add('hidden');
    if (target) {
      $('#n_' + target)?.classList.remove('drop');
      const exists = S.layout.edges.some(x => (x.from === n.id && x.to === target) || (x.from === target && x.to === n.id));
      if (!exists) { S.layout.edges.push({ id: uid('e'), from: n.id, to: target }); renderEdges(); flushSave(); toast(`Conectado: ${n.title} ⟷ ${nodeById(target).title}`); }
    }
  };
  addEventListener('mousemove', mv); addEventListener('mouseup', up);
}

// ------------------------------------------------------------------ events / log
const flowing = new Map();
function onEvent(ev) {
  S.log.push(ev); if (S.log.length > 300) S.log.shift();
  appendLog(ev);
  if ($('#log').classList.contains('hidden')) { S.logUnread++; const p = $('#logCount'); p.textContent = S.logUnread; p.classList.remove('hidden'); }
  const e = S.layout.edges.find(x => (x.from === ev.from && x.to === ev.to) || (x.from === ev.to && x.to === ev.from));
  if (e) {
    clearTimeout(flowing.get(e.id)); flowing.set(e.id, setTimeout(() => { flowing.delete(e.id); renderEdges(); }, 2200)); renderEdges();
  }
}
const KIND = { ask: 'pedido', send: 'mensagem', reply: 'resposta', note: 'nota' };
function appendLog(ev) {
  const body = $('#logBody');
  $('.log-empty', body)?.remove();
  const t = new Date(ev.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  body.append(h('div', { class: 'lg' },
    h('div', { class: 'lh' }, h('span', { class: 'k ' + ev.kind }, (KIND[ev.kind] || ev.kind) + (ev.id ? ' #' + ev.id : '')), h('b', {}, ev.fromTitle || '?'), '→', h('b', {}, ev.toTitle || '?'), h('time', {}, t)),
    h('div', { class: 'lt' }, ev.text || '')));
  body.scrollTop = body.scrollHeight;
}
function renderLogEmpty() { const b = $('#logBody'); if (!b.children.length) b.append(h('div', { class: 'log-empty' }, 'Quando um agente usar "orq ask", "orq send" ou "orq reply", as mensagens aparecem aqui.')); }

// ------------------------------------------------------------------ modais
function modal({ title, sub, body, foot, wide, onClose }) {
  const root = $('#modalRoot');
  const ov = h('div', { class: 'overlay' });
  const m = h('div', { class: 'modal' + (wide ? ' wide' : '') },
    h('div', { class: 'modal-head' }, title, sub ? h('span', { class: 'sub' }, sub) : null),
    h('div', { class: 'modal-body' }, body), h('div', { class: 'modal-foot' }, foot || []));
  ov.append(m); root.append(ov);
  const close = () => { ov.remove(); document.removeEventListener('keydown', onKey, true); onClose && onClose(); };
  const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  ov.addEventListener('mousedown', e => { if (e.target === ov) close(); });
  setTimeout(() => { const f = $('input,textarea,select', m); f && f.focus(); }, 20);
  return { close, el: m };
}
function field(label, input, small) { return h('label', { class: 'field' }, h('span', {}, label), input, small ? h('small', {}, small) : null); }

function openWorkspaceModal(existing) {
  const name = h('input', { type: 'text', value: existing ? existing.name : '', placeholder: 'Ex.: Cerebro, IC BPMN, Projeto X' });
  const dir = h('input', { type: 'text', value: existing ? existing.dir : '', placeholder: S.meta.platform === 'win32' ? 'C:\\Users\\voce\\OneDrive\\Cerebro' : '/home/voce/projeto' });
  const create = h('input', { type: 'checkbox' });
  const body = h('div', {},
    field('Nome', name),
    field('Pasta local', dir, 'Cole o caminho completo da pasta. Os terminais abrem nela e a árvore de arquivos mostra o conteúdo. Dica: no Explorer, clique na barra de endereço e copie. Pasta do usuário: ' + S.meta.home),
    existing ? null : h('label', { class: 'chk' }, create, ' Criar a pasta se ainda não existir'));
  const save = async () => {
    try {
      let w;
      if (existing) w = await api('PATCH', '/api/workspaces/' + existing.id, { name: name.value, dir: dir.value });
      else w = await api('POST', '/api/workspaces', { name: name.value, dir: dir.value, create: create.checked });
      await loadWorkspaces(); await openWorkspace(w.id); m.close();
      toast(existing ? 'Workspace atualizado.' : (S.layout.importedFrom ? `Workspace "${w.name}" criado a partir do modelo .orquestra/layout.json da pasta.` : `Workspace "${w.name}" criado.`), 'ok');
      if (!existing && S.layout.nodes.length) fitAll();
    } catch (e) { toast(e.message, 'err'); }
  };
  [name, dir].forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') save(); }));
  const m = modal({ title: existing ? 'Configurar workspace' : 'Novo workspace', body,
    foot: [existing ? h('button', { class: 'ghost danger left', onclick: () => removeWorkspace(existing, m) }, 'Remover workspace') : null,
      existing ? h('button', { class: 'ghost', title: 'Grava o canvas atual em .orquestra/layout.json dentro da pasta, para recriar o time em outro lugar', onclick: async () => { try { await flushSave(); const r = await api('POST', '/api/template/' + existing.id); toast('Modelo salvo em ' + r.path, 'ok'); } catch (e) { toast(e.message, 'err'); } } }, 'Salvar modelo na pasta') : null,
      h('button', { class: 'ghost', onclick: () => m.close() }, 'Cancelar'), h('button', { class: 'primary', onclick: save }, existing ? 'Salvar' : 'Criar')] });
}
async function removeWorkspace(w, m) {
  if (!confirm(`Remover o workspace "${w.name}" do Orquestra?\n\nOs terminais dele serão encerrados. A pasta e os arquivos NÃO são apagados.`)) return;
  try { await api('DELETE', '/api/workspaces/' + w.id); m.close(); await loadWorkspaces(); await openWorkspace(S.workspaces[0]?.id || null); }
  catch (e) { toast(e.message, 'err'); }
}

function openTermSettings(n, isNew) {
  const title = h('input', { type: 'text', value: n.title });
  const preset = h('select', {}, S.meta.presets.map(p => h('option', { value: p.id, selected: p.id === n.preset }, p.label)));
  const cmd = h('input', { type: 'text', value: n.command || '', placeholder: 'ex.: claude --model sonnet   (vazio = só o shell)' });
  const cwd = h('input', { type: 'text', value: n.cwd || '', placeholder: '(raiz do workspace)' });
  const delivery = h('select', {}, h('option', { value: 'agent', selected: !n.delivery || n.delivery === 'agent' }, 'Agente de IA — cola a mensagem e aperta Enter'), h('option', { value: 'type', selected: n.delivery === 'type' }, 'Agente de IA — digita a mensagem (se colar não funcionar)'), h('option', { value: 'shell', selected: n.delivery === 'shell' }, 'Shell — mostra a mensagem como comentário (#)'));
  preset.addEventListener('change', () => { const p = S.meta.presets.find(x => x.id === preset.value); cmd.value = p.command; delivery.value = p.delivery; });
  const body = h('div', {},
    field('Nome do nó', title, 'É o nome que os outros agentes usam: orq ask "' + n.title + '" …'),
    h('div', { class: 'row' }, field('Tipo', preset), field('Subpasta (relativa ao workspace)', cwd)),
    field('Comando inicial', cmd, 'Roda dentro do shell ao iniciar. Quando o agente fecha, o shell continua aberto.'),
    field('Como receber mensagens de outros agentes', delivery));
  const save = async (restart) => {
    n.title = title.value.trim() || n.title; n.preset = preset.value; n.command = cmd.value.trim(); n.cwd = cwd.value.trim().replace(/^[\\/]+/, ''); n.delivery = delivery.value;
    const el = $('#n_' + n.id); $('.node-title', el).textContent = n.title; $('.kind', el).style.background = presetOf(n).color;
    await flushSave(); m.close();
    const t = S.terms.get(n.id);
    if (restart || (isNew) || (t && !t.running)) { if (restart || isNew) startTerm(n.id); else renderOff(n); }
  };
  const t = S.terms.get(n.id);
  const m = modal({ title: isNew ? 'Novo terminal' : 'Configurar terminal', sub: ws()?.dir, body,
    foot: [h('button', { class: 'ghost', onclick: () => m.close() }, 'Cancelar'),
      !isNew && t && t.running ? h('button', { onclick: () => save(false) }, 'Salvar') : null,
      h('button', { class: 'primary', onclick: () => save(!isNew && t && t.running ? true : !!isNew) }, isNew ? 'Criar e iniciar' : (t && t.running ? 'Salvar e reiniciar' : 'Salvar'))] });
}

function openRoleEditor(n) {
  const role = Object.assign({ name: '', color: COLORS[0], instructions: '' }, n.role || {});
  const name = h('input', { type: 'text', value: role.name, placeholder: 'Ex.: Coordenador, Executor, Revisor…' });
  const instr = h('textarea', { placeholder: 'O que este nó faz, o que não deve fazer, com quem fala e em que formato responde.' });
  instr.value = role.instructions;
  let color = role.color;
  const colors = h('div', { class: 'colors' }, COLORS.map(c => h('span', { class: 'c' + (c === color ? ' on' : ''), style: { background: c }, onclick: ev => { color = c; $$('.c', colors).forEach(x => x.classList.remove('on')); ev.target.classList.add('on'); } })));
  const chips = h('div', { class: 'chips' }, S.meta.roles.map(r => h('span', { class: 'chip', style: { borderColor: r.color + '88' }, onclick: () => {
    name.value = r.name; instr.value = r.instructions; color = r.color; $$('.c', colors).forEach(x => x.classList.toggle('on', x.style.background && rgbEq(x.style.background, r.color)));
  } }, r.name)));
  const body = h('div', {},
    field('Modelos prontos', chips),
    h('div', { class: 'row' }, field('Nome do papel', name), field('Cor', colors)),
    field('Responsabilidades e instruções', instr, n.type === 'terminal' ? 'O agente lê isso com "orq whoami" ou quando você envia o briefing.' : 'Agentes conectados veem o papel da nota em "orq peers".'));
  const isT = n.type === 'terminal';
  const apply = async (brief) => {
    n.role = name.value.trim() ? { name: name.value.trim(), color, instructions: instr.value.trim() } : null;
    renderRole(n); await flushSave(); m.close();
    if (brief) sendBriefing(n);
  };
  const m = modal({ title: 'Papel de "' + n.title + '"', body,
    foot: [n.role ? h('button', { class: 'ghost danger left', onclick: () => { name.value = ''; apply(false); } }, 'Remover papel') : null,
      h('button', { class: 'ghost', onclick: () => m.close() }, 'Cancelar'),
      isT ? h('button', { onclick: () => apply(true) }, 'Salvar e enviar briefing') : null,
      h('button', { class: 'primary', onclick: () => apply(false) }, 'Salvar')] });
}
function rgbEq(rgb, hex) {
  const m = rgb.match(/\d+/g); if (!m) return false;
  const v = '#' + m.slice(0, 3).map(x => (+x).toString(16).padStart(2, '0')).join('');
  return v.toLowerCase() === hex.toLowerCase();
}

function openHelp() {
  const k = s => h('span', { class: 'kbd' }, s);
  const body = h('div', { class: 'help' },
    h('h4', {}, 'Canvas'),
    h('div', { class: 'help-grid' },
      h('span', {}, 'Arrastar o fundo'), h('span', {}, 'mover a visão (ou botão do meio / ', k('Espaço'), ' + arrastar)'),
      h('span', {}, 'Roda do mouse'), h('span', {}, 'zoom no fundo; ', k('Ctrl'), ' + roda dá zoom em qualquer lugar; ', k('Shift'), ' + roda move na horizontal'),
      h('span', {}, 'Duplo clique no fundo'), h('span', {}, 'nova nota'),
      h('span', {}, 'Botão direito no fundo'), h('span', {}, 'criar terminal ou nota naquele ponto'),
      h('span', {}, 'Bolinha na borda do nó'), h('span', {}, 'arraste até outro nó para conectar; clique na linha e no × para desfazer'),
      h('span', {}, k('Alt'), ' ao arrastar'), h('span', {}, 'encaixa na grade'),
      h('span', {}, k('F'), ' / ', k('0')), h('span', {}, 'enquadrar tudo / zoom 100%'),
      h('span', {}, k('Delete')), h('span', {}, 'exclui o nó ou a conexão selecionada (fora do terminal)'),
      h('span', {}, k('Ctrl+B'), ' / ', k('Ctrl+J')), h('span', {}, 'árvore de arquivos / painel de mensagens'),
      h('span', {}, k('Ctrl+Shift+C/V')), h('span', {}, 'copiar / colar no terminal')),
    h('h4', {}, 'Comunicação entre agentes (dentro de qualquer terminal)'),
    h('div', { class: 'help-grid' },
      h('code', {}, 'orq peers'), h('span', {}, 'quem está conectado a mim'),
      h('code', {}, 'orq whoami'), h('span', {}, 'meu nome, papel e workspace'),
      h('code', {}, 'orq ask Codex "faça X"'), h('span', {}, 'delega e espera a resposta'),
      h('code', {}, 'orq reply 7 "feito: …"'), h('span', {}, 'responde ao pedido #7'),
      h('code', {}, 'orq send Revisor "…"'), h('span', {}, 'manda sem esperar'),
      h('code', {}, 'orq read Codex --lines 80'), h('span', {}, 'lê a tela de outro agente'),
      h('code', {}, 'orq note Plano'), h('span', {}, 'lê uma nota conectada'),
      h('code', {}, 'orq note-write Plano "…"'), h('span', {}, 'acrescenta na nota (--replace substitui)')),
    h('p', { style: { color: 'var(--muted)' } }, 'Só nós ligados por uma linha conseguem conversar. Para um agente aprender a usar o orq, use ⋯ → "Enviar briefing ao agente". Mensagens chegam coladas no terminal de destino como [orq #id] …'),
    h('h4', {}, 'Observações'),
    h('p', { style: { color: 'var(--muted)', margin: 0 } }, 'Os terminais continuam rodando quando você troca de workspace ou recarrega a página; só param quando você fecha o servidor. Para selecionar texto com precisão no terminal, use ⤢ (foco em 100%). Dados ficam em ' + S.meta.dataDir + '.'));
  const m = modal({ title: 'Orquestra — atalhos e ajuda', sub: 'v' + S.meta.version, body, foot: [h('button', { class: 'primary', onclick: () => m.close() }, 'Fechar')] });
}

// ------------------------------------------------------------------ file tree
const treeOpen = new Set();
async function renderTree() {
  const body = $('#treeBody');
  if (!S.wsId) { body.innerHTML = '<div class="tree-note">Nenhum workspace.</div>'; return; }
  $('#treeTitle').textContent = ws().name;
  body.innerHTML = '';
  body.append(await treeLevel('', 0));
}
async function treeLevel(rel, depth) {
  const wrap = h('div', {});
  let r;
  try { r = await api('GET', `/api/fs?ws=${S.wsId}&path=${encodeURIComponent(rel)}&hidden=${$('#treeHidden').checked ? 1 : 0}`); }
  catch (e) { wrap.append(h('div', { class: 'tree-note' }, e.message)); return wrap; }
  if (!r.items.length && depth === 0) wrap.append(h('div', { class: 'tree-note' }, 'Pasta vazia.'));
  for (const it of r.items) {
    const open = treeOpen.has(it.path);
    const row = h('div', { class: 'tr', style: { paddingLeft: (6 + depth * 14) + 'px' }, draggable: 'true', title: it.path },
      h('span', { class: 'tw' }, it.dir ? (open ? '▾' : '▸') : ''),
      h('span', { class: 'ti' }, it.dir ? '📁' : fileIcon(it.name)),
      h('span', { class: 'tn' }, it.name),
      !it.dir && it.size != null ? h('span', { class: 'ts' }, fmtSize(it.size)) : null);
    const kids = h('div', { class: open ? '' : 'hidden' });
    row.addEventListener('dragstart', e => { e.dataTransfer.setData('application/x-orq', JSON.stringify(it)); e.dataTransfer.effectAllowed = 'copy'; });
    row.addEventListener('click', async () => {
      if (!it.dir) return previewFile(it);
      if (treeOpen.has(it.path)) { treeOpen.delete(it.path); kids.classList.add('hidden'); $('.tw', row).textContent = '▸'; }
      else { treeOpen.add(it.path); $('.tw', row).textContent = '▾'; kids.innerHTML = ''; kids.append(await treeLevel(it.path, depth + 1)); kids.classList.remove('hidden'); }
    });
    row.addEventListener('contextmenu', e => {
      e.preventDefault();
      const items = it.dir
        ? S.meta.presets.filter(p => p.id !== 'custom').map(p => ({ label: 'Abrir ' + p.label + ' aqui', color: p.color, fn: () => addTerminal(p, { cwd: it.path, title: uniqueTitle(p.label + ' · ' + it.name) }) }))
        : [{ label: 'Pré-visualizar', fn: () => previewFile(it) }, { label: 'Fixar no canvas como nota', fn: () => pinFile(it) }];
      items.push('-', { label: 'Copiar caminho', fn: () => navigator.clipboard.writeText(joinPath(ws().dir, it.path)) });
      showCtx(e.clientX, e.clientY, items);
    });
    if (open && it.dir) treeLevel(it.path, depth + 1).then(x => kids.append(x));
    wrap.append(row, kids);
  }
  if (r.truncated) wrap.append(h('div', { class: 'tree-note' }, 'Mostrando os primeiros 1000 itens.'));
  return wrap;
}
function joinPath(base, rel) { const sep = S.meta.platform === 'win32' ? '\\' : '/'; return base + sep + rel.split('/').join(sep); }
function fileIcon(n) {
  const e = (n.split('.').pop() || '').toLowerCase();
  if (['md', 'markdown', 'txt'].includes(e)) return '📝';
  if (['js', 'ts', 'py', 'json', 'html', 'css', 'bat', 'ps1', 'sh', 'yml', 'yaml', 'toml'].includes(e)) return '⌘';
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp'].includes(e)) return '🖼';
  if (['pdf', 'docx', 'xlsx', 'pptx'].includes(e)) return '📄';
  return '·';
}
function fmtSize(b) { return b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(0) + ' KB' : (b / 1048576).toFixed(1) + ' MB'; }
async function previewFile(it) {
  let r;
  try { r = await api('GET', `/api/file?ws=${S.wsId}&path=${encodeURIComponent(it.path)}`); } catch (e) { return toast(e.message, 'err'); }
  const isMd = /\.(md|markdown)$/i.test(it.name);
  const content = r.binary ? h('div', { class: 'tree-note' }, `Arquivo binário (${fmtSize(r.size)}) — sem pré-visualização.`)
    : isMd ? h('div', { class: 'note-view', style: { position: 'static' }, html: renderMd(r.content) }) : h('pre', { class: 'preview' }, r.content);
  const m = modal({ title: it.name, sub: it.path, wide: true, body: content,
    foot: [h('button', { class: 'ghost left', onclick: () => navigator.clipboard.writeText(joinPath(ws().dir, it.path)).then(() => toast('Caminho copiado.')) }, 'Copiar caminho'),
      h('button', { class: 'ghost', onclick: () => m.close() }, 'Fechar'),
      !r.binary ? h('button', { class: 'primary', onclick: () => { m.close(); pinFile(it); } }, 'Fixar no canvas') : null] });
}

// ------------------------------------------------------------------ workspaces
async function loadWorkspaces() {
  S.workspaces = await api('GET', '/api/workspaces');
  const sel = $('#wsSelect');
  sel.innerHTML = '';
  for (const w of S.workspaces) sel.append(h('option', { value: w.id }, w.name));
  sel.disabled = !S.workspaces.length;
}
async function openWorkspace(id) {
  if (S.wsId) await flushSave();
  // desmonta terminais da tela (os processos continuam no servidor)
  for (const t of S.terms.values()) t.term.dispose();
  S.terms.clear(); nodesEl.innerHTML = ''; edgeLayer.innerHTML = ''; S.sel = null; S.maxZ = 1;
  S.wsId = id || null;
  store.set('lastWs', S.wsId);
  if (!S.wsId) { S.layout = { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }; applyView(); updateEmpty(); renderTree(); return; }
  $('#wsSelect').value = S.wsId;
  S.layout = await api('GET', '/api/layout/' + S.wsId);
  S.layout.viewport = S.layout.viewport || { x: 0, y: 0, zoom: 1 };
  applyView();
  for (const n of S.layout.nodes) mountNode(n);
  renderEdges(); updateEmpty();
  document.title = 'Orquestra · ' + ws().name;
  if (!$('#tree').classList.contains('hidden')) { treeOpen.clear(); renderTree(); }
}
function updateEmpty() {
  $('#empty').classList.toggle('hidden', !!S.wsId);
  $('#hint').textContent = !S.wsId ? '' : S.layout.nodes.length ? 'Arraste a bolinha da borda de um nó até outro para conectar · ? para ajuda'
    : 'Clique em "+ Terminal" ou dê duplo clique no fundo para criar uma nota · botão direito para mais opções';
}

// ------------------------------------------------------------------ top bar
function wireTopbar() {
  const pm = $('#presetMenu');
  fillMenu(pm, S.meta.presets.map(p => ({ label: p.label, color: p.color, hint: p.command || 'shell', fn: () => { if (!S.wsId) return openWorkspaceModal(); addTerminal(p); } })));
  $('#btnAddTerm').addEventListener('click', e => { e.stopPropagation(); if (!S.wsId) return openWorkspaceModal(); pm.classList.toggle('open'); });
  $('#btnAddNote').addEventListener('click', () => { if (!S.wsId) return openWorkspaceModal(); addNote({}, true); });
  $('#btnNewWs').addEventListener('click', () => openWorkspaceModal());
  $('#emptyNewWs').addEventListener('click', () => openWorkspaceModal());
  $('#btnWsMenu').addEventListener('click', () => { if (ws()) openWorkspaceModal(ws()); else openWorkspaceModal(); });
  $('#wsSelect').addEventListener('change', e => openWorkspace(e.target.value));
  $('#btnZoomIn').addEventListener('click', () => zoomCenter(1.2));
  $('#btnZoomOut').addEventListener('click', () => zoomCenter(1 / 1.2));
  $('#btnZoomReset').addEventListener('click', () => { const v = view(); zoomCenter(1 / v.zoom); });
  $('#btnFit').addEventListener('click', fitAll);
  $('#btnHelp').addEventListener('click', openHelp);
  $('#btnTree').addEventListener('click', toggleTree);
  $('#btnLog').addEventListener('click', toggleLog);
  $('#treeRefresh').addEventListener('click', renderTree);
  $('#treeHidden').addEventListener('change', renderTree);
  $('#logClear').addEventListener('click', () => { $('#logBody').innerHTML = ''; renderLogEmpty(); });
}
function toggleTree() {
  const t = $('#tree'); t.classList.toggle('hidden'); $('#btnTree').classList.toggle('on', !t.classList.contains('hidden'));
  store.set('tree', !t.classList.contains('hidden'));
  if (!t.classList.contains('hidden')) renderTree();
}
function toggleLog() {
  const l = $('#log'); l.classList.toggle('hidden'); $('#btnLog').classList.toggle('on', !l.classList.contains('hidden'));
  store.set('logPanel', !l.classList.contains('hidden'));
  if (!l.classList.contains('hidden')) { S.logUnread = 0; $('#logCount').classList.add('hidden'); }
}

document.addEventListener('keydown', e => {
  const tgt = e.target;
  const typing = tgt.closest && (tgt.closest('.xterm') || tgt.tagName === 'TEXTAREA' || tgt.tagName === 'INPUT' || tgt.tagName === 'SELECT' || tgt.isContentEditable);
  if (e.ctrlKey && !e.shiftKey && e.code === 'KeyB') { e.preventDefault(); toggleTree(); return; }
  if (e.ctrlKey && !e.shiftKey && e.code === 'KeyJ') { e.preventDefault(); toggleLog(); return; }
  if (typing) return;
  if (e.code === 'Space' && !spaceDown) { spaceDown = true; canvas.classList.add('space'); e.preventDefault(); }
  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (!S.sel) return;
    e.preventDefault();
    if (S.sel.kind === 'edge') removeEdge(S.sel.id); else { const n = nodeById(S.sel.id); if (n) deleteNode(n); }
  }
  if (e.key === 'f' || e.key === 'F') fitAll();
  if (e.key === '0') $('#btnZoomReset').click();
  if (e.key === '+' || e.key === '=') zoomCenter(1.2);
  if (e.key === '-') zoomCenter(1 / 1.2);
  if (e.key === '?') openHelp();
});
document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('#topbar button, .node-head button'); if (b) b.blur(); });
document.addEventListener('keyup', e => { if (e.code === 'Space') { spaceDown = false; canvas.classList.remove('space'); } });

let resizeT;
window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => { for (const id of S.terms.keys()) fitTerm(id); }, 120); });

// ------------------------------------------------------------------ boot
(async function boot() {
  try {
    S.meta = await api('GET', '/api/meta');
  } catch (e) {
    document.body.innerHTML = '<div style="padding:40px;font-family:sans-serif;color:#dfe3ea">Não consegui falar com o servidor do Orquestra. Abra pelo atalho iniciar.bat e recarregue esta página.</div>';
    return;
  }
  wireTopbar();
  connect();
  await loadWorkspaces();
  try { (await api('GET', '/api/log')).forEach(ev => { S.log.push(ev); appendLog(ev); }); } catch {}
  renderLogEmpty();
  if (store.get('tree', false)) toggleTree();
  if (store.get('logPanel', false)) toggleLog();
  const last = store.get('lastWs', null);
  await openWorkspace(S.workspaces.find(w => w.id === last) ? last : S.workspaces[0]?.id);
})();
})();
