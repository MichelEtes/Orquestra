#!/usr/bin/env node
'use strict';
/*
 * Orquestra — servidor local
 * Canvas de agentes CLI com terminais PTY reais, notas, conexões e delegação.
 * Tudo roda em 127.0.0.1. Nenhuma conta, nenhuma nuvem.
 */
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn: spawnProc } = require('child_process');
const { WebSocketServer } = require('ws');
const { Terminal: HeadlessTerminal } = require('@xterm/headless');
const { SerializeAddon } = require('@xterm/addon-serialize');

let pty;
try { pty = require('@lydell/node-pty'); }
catch (e1) {
  try { pty = require('node-pty'); }
  catch (e2) {
    console.error('\n[Orquestra] Não consegui carregar o node-pty.');
    console.error('Rode "npm install" na pasta do app e tente de novo.\n');
    console.error(e1.message);
    process.exit(1);
  }
}

// ---------------------------------------------------------------- config
const APP_DIR = __dirname;
const IS_WIN = process.platform === 'win32';
const DATA_DIR = process.env.ORQ_DATA || path.join(os.homedir(), '.orquestra');
const LAYOUT_DIR = path.join(DATA_DIR, 'layouts');
const BIN_DIR = path.join(DATA_DIR, 'bin');
const WS_FILE = path.join(DATA_DIR, 'workspaces.json');
const RUNTIME_FILE = path.join(DATA_DIR, 'runtime.json');
const START_PORT = parseInt(process.env.ORQ_PORT || '7777', 10);
const NO_OPEN = () => process.argv.includes('--no-open') || process.env.ORQ_NO_OPEN === '1';
const TOKEN = crypto.randomBytes(24).toString('hex');
const SCROLLBACK = 5000;

fs.mkdirSync(LAYOUT_DIR, { recursive: true });
fs.mkdirSync(BIN_DIR, { recursive: true });

const PRESETS = [
  { id: 'shell', label: 'Shell', command: '', delivery: 'shell', color: '#8a93a6' },
  { id: 'claude', label: 'Claude Code', command: 'claude', delivery: 'agent', color: '#d97757' },
  { id: 'codex', label: 'Codex', command: 'codex', delivery: 'agent', color: '#10a37f' },
  { id: 'gemini', label: 'Gemini CLI', command: 'gemini', delivery: 'agent', color: '#4c8df6' },
  { id: 'opencode', label: 'OpenCode', command: 'opencode', delivery: 'agent', color: '#b48cf2' },
  { id: 'custom', label: 'Comando personalizado', command: '', delivery: 'agent', color: '#e0b341' }
];

const ROLE_PRESETS = [
  { name: 'Coordenador', color: '#e0b341', instructions: 'Você coordena o time. Quebre o objetivo em tarefas, delegue para os agentes conectados com "orq ask", acompanhe as respostas e consolide o resultado final. Não execute tarefas longas sozinho se houver um executor conectado.' },
  { name: 'Executor', color: '#10a37f', instructions: 'Você executa as tarefas que chegam pelo orq. Faça o trabalho no diretório do workspace e, ao terminar, responda com "orq reply <id> \"resumo do que foi feito\"".' },
  { name: 'Revisor', color: '#4c8df6', instructions: 'Você revisa o trabalho dos outros agentes. Leia os arquivos e a saída deles (orq read), aponte erros concretos e responda com "orq reply" contendo aprovação ou correções necessárias.' },
  { name: 'Pesquisador', color: '#b48cf2', instructions: 'Você levanta informações e contexto. Leia notas conectadas (orq note) e arquivos do workspace, e devolva um resumo objetivo com fontes.' },
  { name: 'Documentador', color: '#d97757', instructions: 'Você registra decisões e resultados em notas conectadas usando "orq note-write". Mantenha as notas curtas e atualizadas.' }
];

// ---------------------------------------------------------------- storage
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJsonAtomic(file, data) {
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}
let workspaces = readJson(WS_FILE, []);
function saveWorkspaces() { writeJsonAtomic(WS_FILE, workspaces); }
function getWs(id) { return workspaces.find(w => w.id === id); }
function layoutFile(wsId) { return path.join(LAYOUT_DIR, wsId.replace(/[^a-z0-9_-]/gi, '') + '.json'); }
const layoutCache = new Map();
function getLayout(wsId) {
  if (!layoutCache.has(wsId)) {
    let l = readJson(layoutFile(wsId), null);
    if (!l) l = importTemplate(wsId) || { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } };
    layoutCache.set(wsId, l);
  }
  return layoutCache.get(wsId);
}
/** Modelo de workspace guardado na própria pasta: <pasta>/.orquestra/layout.json
 *  É usado só quando o workspace ainda não tem layout salvo. Os ids ganham o prefixo
 *  do workspace para dois workspaces com o mesmo modelo não colidirem. */
function templatePath(w) { return path.join(w.dir, '.orquestra', 'layout.json'); }
function importTemplate(wsId) {
  const w = getWs(wsId); if (!w) return null;
  const t = readJson(templatePath(w), null);
  if (!t || !Array.isArray(t.nodes)) return null;
  const map = new Map();
  const nid = id => { if (!map.has(id)) map.set(id, wsId.slice(3, 9) + '_' + String(id).replace(/[^\w-]/g, '')); return map.get(id); };
  const nodes = t.nodes.map(n => Object.assign({}, n, { id: nid(n.id) }));
  const edges = (t.edges || []).map((e, i) => ({ id: 'e' + i + '_' + wsId.slice(3, 9), from: nid(e.from), to: nid(e.to) }))
    .filter(e => nodes.some(n => n.id === e.from) && nodes.some(n => n.id === e.to));
  const layout = { nodes, edges, viewport: t.viewport || { x: 40, y: 40, zoom: 0.7 }, importedFrom: '.orquestra/layout.json' };
  writeJsonAtomic(layoutFile(wsId), layout);
  return layout;
}
function setLayout(wsId, layout) {
  layoutCache.set(wsId, layout);
  writeJsonAtomic(layoutFile(wsId), layout);
}
function newId(prefix) { return prefix + '_' + crypto.randomBytes(5).toString('hex'); }

// ---------------------------------------------------------------- helpers
function safeJoin(base, rel) {
  const target = path.resolve(base, rel || '.');
  const b = path.resolve(base);
  if (target !== b && !target.startsWith(b + path.sep)) throw new Error('Caminho fora do workspace');
  return target;
}
function defaultShell() {
  if (IS_WIN) {
    const pwsh = (process.env.PATH || '').split(';').some(p => p && fs.existsSync(path.join(p, 'pwsh.exe')));
    return { file: pwsh ? 'pwsh.exe' : 'powershell.exe', args: ['-NoLogo'] };
  }
  return { file: process.env.SHELL || '/bin/bash', args: ['-l'] };
}
function writeCliWrappers() {
  const cli = path.join(APP_DIR, 'orq.js');
  const exe = process.execPath;
  // Dentro do app (Electron), o próprio Orquestra.exe roda o orq em modo Node,
  // então a CLI funciona mesmo sem Node.js instalado no PC.
  const electron = !!process.versions.electron;
  const fwd = x => x.replace(/\\/g, '/');
  if (electron) {
    fs.writeFileSync(path.join(BIN_DIR, 'orq.cmd'), `@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${exe}" "${cli}" %*\r\n`);
    fs.writeFileSync(path.join(BIN_DIR, 'orq'), `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${fwd(exe)}" "${fwd(cli)}" "$@"\n`);
  } else {
    fs.writeFileSync(path.join(BIN_DIR, 'orq.cmd'), `@echo off\r\n"${exe}" "${cli}" %*\r\n`);
    fs.writeFileSync(path.join(BIN_DIR, 'orq'), `#!/bin/sh\nexec "${fwd(exe)}" "${fwd(cli)}" "$@"\n`);
  }
  try { fs.chmodSync(path.join(BIN_DIR, 'orq'), 0o755); } catch {}
}
function openBrowser(url) {
  if (NO_OPEN()) return;
  let cmd, args;
  if (IS_WIN) { cmd = 'cmd'; args = ['/c', 'start', '""', url]; }
  else if (process.platform === 'darwin') { cmd = 'open'; args = [url]; }
  else { cmd = 'xdg-open'; args = [url]; }
  try { spawnProc(cmd, args, { detached: true, stdio: 'ignore', windowsVerbatimArguments: IS_WIN }).unref(); } catch {}
}

// ---------------------------------------------------------------- PTY sessions
/** @type {Map<string, any>} */
const sessions = new Map();
const clients = new Set();

function broadcast(msg) {
  const s = JSON.stringify(msg);
  for (const c of clients) if (c.readyState === 1) c.send(s);
}
function sendTo(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }

function findNode(nodeId) {
  for (const w of workspaces) {
    const n = getLayout(w.id).nodes.find(x => x.id === nodeId);
    if (n) return { ws: w, node: n, layout: getLayout(w.id) };
  }
  return null;
}

function startSession(nodeId, opts = {}) {
  const found = findNode(nodeId);
  if (!found) throw new Error('Nó não encontrado (salve o layout antes de iniciar)');
  const { ws, node } = found;
  if (node.type !== 'terminal') throw new Error('Nó não é um terminal');
  stopSession(nodeId);

  let cwd = ws.dir;
  if (node.cwd) { try { cwd = safeJoin(ws.dir, node.cwd); } catch {} }
  if (!fs.existsSync(cwd)) cwd = ws.dir;

  const cols = Math.max(20, opts.cols || 100), rows = Math.max(5, opts.rows || 30);
  const shell = defaultShell();
  const env = Object.assign({}, process.env, {
    ORQ_URL: `http://127.0.0.1:${PORT}`,
    ORQ_TOKEN: TOKEN,
    ORQ_NODE: nodeId,
    ORQ_WS: ws.id,
    ORQ_NAME: node.title || nodeId,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor'
  });
  delete env.ELECTRON_RUN_AS_NODE;
  const sep = IS_WIN ? ';' : ':';
  const pathKey = Object.keys(env).find(k => k.toUpperCase() === 'PATH') || 'PATH';
  env[pathKey] = BIN_DIR + sep + (env[pathKey] || '');

  const p = pty.spawn(shell.file, shell.args, { name: 'xterm-256color', cols, rows, cwd, env, useConpty: true });
  const head = new HeadlessTerminal({ cols, rows, scrollback: SCROLLBACK, allowProposedApi: true });
  const ser = new SerializeAddon();
  head.loadAddon(ser);

  const sess = { id: nodeId, wsId: ws.id, pty: p, head, ser, cols, rows, startedAt: Date.now(), alive: true, inbox: [] };
  sessions.set(nodeId, sess);

  p.onData(d => {
    head.write(d);
    broadcast({ type: 'data', nodeId, data: d });
  });
  p.onExit(({ exitCode }) => {
    sess.alive = false;
    if (sessions.get(nodeId) === sess) {
      broadcast({ type: 'status', nodeId, running: false, exitCode });
    }
  });

  const command = (node.command || '').trim();
  if (command) setTimeout(() => { if (sess.alive) p.write(command + '\r'); }, IS_WIN ? 900 : 350);

  broadcast({ type: 'status', nodeId, running: true });
  return sess;
}

function stopSession(nodeId) {
  const s = sessions.get(nodeId);
  if (!s) return;
  sessions.delete(nodeId);
  try { s.pty.kill(); } catch {}
  try { s.head.dispose(); } catch {}
  broadcast({ type: 'status', nodeId, running: false });
}

function screenText(sess, lines = 60) {
  const buf = sess.head.buffer.active;
  const out = [];
  for (let i = 0; i < buf.length; i++) {
    const l = buf.getLine(i);
    out.push(l ? l.translateToString(true) : '');
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return out.slice(-lines).join('\n');
}

/** Digita uma mensagem no terminal de destino. */
function deliver(targetId, text, mode) {
  const s = sessions.get(targetId);
  if (!s || !s.alive) throw new Error('O terminal de destino não está rodando');
  const flat = text.replace(/\r?\n/g, ' ⏎ ').replace(/\s+/g, ' ').trim();
  if (mode === 'shell') {
    s.pty.write('# ' + flat.replace(/[`$]/g, '') + '\r');
    return;
  }
  if (mode === 'type') { // digita sem bracketed paste (para CLIs que não entendem colagem)
    s.pty.write(flat);
    setTimeout(() => { if (s.alive) s.pty.write('\r'); }, 250);
    return;
  }
  // modo agente: colagem com bracketed paste + Enter separado (funciona em Claude Code, Codex, Gemini, OpenCode)
  s.pty.write('\x1b[200~' + flat + '\x1b[201~');
  setTimeout(() => { if (s.alive) s.pty.write('\r'); }, 250);
}

// ---------------------------------------------------------------- delegação
let msgSeq = 1;
const pendingAsks = new Map(); // id -> {from,to,waiters:[], reply, createdAt}
const messageLog = []; // últimos eventos

function logEvent(ev) {
  ev.at = Date.now();
  messageLog.push(ev);
  if (messageLog.length > 500) messageLog.shift();
  broadcast({ type: 'event', event: ev });
}

function peersOf(nodeId) {
  const f = findNode(nodeId);
  if (!f) return [];
  const ids = new Set();
  for (const e of f.layout.edges) {
    if (e.from === nodeId) ids.add(e.to);
    if (e.to === nodeId) ids.add(e.from);
  }
  return f.layout.nodes.filter(n => ids.has(n.id));
}
function resolvePeer(fromId, ref) {
  if (!ref) throw new Error('Informe o destino (nome ou id do nó)');
  const peers = peersOf(fromId);
  const r = ref.toLowerCase();
  let hit = peers.find(n => n.id === ref) || peers.find(n => (n.title || '').toLowerCase() === r)
    || peers.find(n => (n.role && n.role.name || '').toLowerCase() === r);
  if (!hit) {
    const names = peers.map(n => `"${n.title}"`).join(', ') || 'nenhum';
    throw new Error(`"${ref}" não está conectado a este nó. Conectados: ${names}`);
  }
  return hit;
}
function label(n) {
  return (n.title || n.id) + (n.role && n.role.name ? ` (papel: ${n.role.name})` : '');
}
function briefingFor(nodeId) {
  const f = findNode(nodeId);
  if (!f) return '';
  const n = f.node;
  const peers = peersOf(nodeId);
  const lines = [];
  lines.push(`[Orquestra] Você é "${n.title}" neste workspace (${f.ws.name}, pasta ${f.ws.dir}).`);
  if (n.role && n.role.name) lines.push(`Seu papel: ${n.role.name}. ${n.role.instructions || ''}`);
  if (peers.length) lines.push('Conectados a você: ' + peers.map(p => `${p.type === 'note' ? 'nota' : 'agente'} "${p.title}"${p.role && p.role.name ? ' [' + p.role.name + ']' : ''}`).join('; ') + '.');
  else lines.push('Nenhum nó conectado a você ainda.');
  lines.push('Para falar com eles rode no terminal o comando orq: "orq peers", "orq ask <nome> <mensagem>" (espera até ~2 min; se demorar, a resposta chega colada aqui como [orq #id] Resposta), "orq send <nome> <mensagem>", "orq reply <id> <resposta>", "orq read <nome>", "orq note <nota>", "orq note-write <nota> <texto>". Quando receber um [orq #id] Pedido, faça o trabalho e responda com orq reply <id> "...". Rode "orq help" para ver tudo. Responda "ok" se entendeu.');
  return lines.join(' ');
}

/** Espera a resposta de um pedido. Se quem espera desistir (timeout ou processo morto),
 *  a resposta passa a ser colada no terminal de quem pediu. */
function waitReply(ask, timeout, res, shape) {
  return new Promise(resolve => {
    let done = false;
    const waiter = r => { if (done) return; done = true; clearTimeout(t); resolve(shape(r)); };
    const drop = () => { const i = ask.waiters.indexOf(waiter); if (i >= 0) ask.waiters.splice(i, 1); };
    const t = setTimeout(() => { if (done) return; done = true; drop(); resolve({ id: ask.id, timeout: true }); }, timeout);
    ask.waiters.push(waiter);
    res.on('close', () => { if (!done) { done = true; clearTimeout(t); drop(); } });
  });
}

async function cliAction(body, res) {
  const from = body.from;
  const f = findNode(from);
  if (!f) throw new Error('Este terminal não pertence a um nó do Orquestra');
  const me = f.node;
  const a = body.args || {};
  switch (body.action) {
    case 'whoami':
      return { id: me.id, title: me.title, role: me.role || null, workspace: { name: f.ws.name, dir: f.ws.dir } };
    case 'peers':
      return peersOf(from).map(n => ({ id: n.id, title: n.title, type: n.type, role: n.role ? n.role.name : '', running: n.type === 'terminal' ? !!(sessions.get(n.id) && sessions.get(n.id).alive) : undefined }));
    case 'briefing':
      return { text: briefingFor(from) };
    case 'send':
    case 'ask': {
      const peer = resolvePeer(from, a.to);
      if (peer.type !== 'terminal') throw new Error(`"${peer.title}" é uma nota. Use orq note-write.`);
      const id = msgSeq++;
      const header = body.action === 'ask'
        ? `[orq #${id}] Pedido de ${label(me)}: ${a.text} — Ao terminar, responda rodando no terminal: orq reply ${id} "sua resposta"`
        : `[orq #${id}] Mensagem de ${label(me)}: ${a.text}`;
      deliver(peer.id, header, peer.delivery || 'agent');
      const ps = sessions.get(peer.id); if (ps) ps.inbox.push({ id, from: me.title, text: a.text, kind: body.action, at: Date.now() });
      logEvent({ kind: body.action, id, from: me.id, to: peer.id, fromTitle: me.title, toTitle: peer.title, text: a.text });
      if (body.action === 'send') return { id, delivered: peer.title };
      const ask = { id, from: me.id, to: peer.id, waiters: [], reply: null, createdAt: Date.now() };
      pendingAsks.set(id, ask);
      if (a.wait === false) return { id, delivered: peer.title, waiting: false };
      const timeout = Math.min(Math.max(parseInt(a.timeout || 110, 10), 5), 7200) * 1000;
      return await waitReply(ask, timeout, res, r => ({ id, reply: r, from: peer.title }));
    }
    case 'reply': {
      const id = parseInt(a.id, 10);
      const ask = pendingAsks.get(id);
      if (!ask) throw new Error(`Pedido #${a.id} não encontrado`);
      ask.reply = a.text;
      logEvent({ kind: 'reply', id, from: me.id, to: ask.from, fromTitle: me.title, toTitle: (findNode(ask.from) || {}).node?.title, text: a.text });
      if (ask.waiters.length) { ask.waiters.splice(0).forEach(w => w(a.text)); }
      else {
        // ninguém esperando: entrega a resposta no terminal de quem pediu
        const asker = findNode(ask.from);
        if (asker && sessions.get(ask.from)) deliver(ask.from, `[orq #${id}] Resposta de ${label(me)}: ${a.text}`, asker.node.delivery || 'agent');
      }
      pendingAsks.delete(id);
      return { ok: true };
    }
    case 'wait': {
      const id = parseInt(a.id, 10);
      const ask = pendingAsks.get(id);
      if (!ask) throw new Error(`Pedido #${a.id} não encontrado ou já respondido`);
      const timeout = Math.min(Math.max(parseInt(a.timeout || 110, 10), 5), 7200) * 1000;
      return await waitReply(ask, timeout, res, r => ({ id, reply: r }));
    }
    case 'read': {
      const peer = resolvePeer(from, a.to);
      if (peer.type === 'note') return { text: noteContent(f.ws, peer) };
      const s = sessions.get(peer.id);
      if (!s) throw new Error(`"${peer.title}" não está rodando`);
      return { text: screenText(s, parseInt(a.lines || 60, 10)) };
    }
    case 'note': {
      const peer = resolvePeer(from, a.to);
      if (peer.type !== 'note') throw new Error(`"${peer.title}" não é uma nota`);
      return { text: noteContent(f.ws, peer) };
    }
    case 'note-write': {
      const peer = resolvePeer(from, a.to);
      if (peer.type !== 'note') throw new Error(`"${peer.title}" não é uma nota`);
      const cur = noteContent(f.ws, peer);
      const next = a.replace ? a.text : (cur ? cur.replace(/\s*$/, '') + '\n\n' : '') + a.text;
      writeNote(f.ws, f.layout, peer, next);
      logEvent({ kind: 'note', from: me.id, to: peer.id, fromTitle: me.title, toTitle: peer.title, text: a.replace ? '(substituiu a nota)' : a.text });
      return { ok: true };
    }
    case 'inbox': {
      const s = sessions.get(from);
      return s ? s.inbox.slice(-30) : [];
    }
    case 'broadcast': {
      const out = [];
      for (const p of peersOf(from)) {
        if (p.type !== 'terminal' || !sessions.get(p.id)) continue;
        const id = msgSeq++;
        deliver(p.id, `[orq #${id}] Mensagem de ${label(me)} para todos: ${a.text}`, p.delivery || 'agent');
        logEvent({ kind: 'send', id, from: me.id, to: p.id, fromTitle: me.title, toTitle: p.title, text: a.text });
        out.push(p.title);
      }
      return { delivered: out };
    }
    default:
      throw new Error('Ação desconhecida: ' + body.action);
  }
}

function noteContent(ws, node) {
  if (node.file) {
    try { return fs.readFileSync(safeJoin(ws.dir, node.file), 'utf8'); } catch { return node.content || ''; }
  }
  return node.content || '';
}
function writeNote(ws, layout, node, text) {
  if (node.file) fs.writeFileSync(safeJoin(ws.dir, node.file), text);
  node.content = text;
  setLayout(ws.id, layout);
  broadcast({ type: 'note-updated', wsId: ws.id, nodeId: node.id, content: text });
}

// ---------------------------------------------------------------- HTTP
const STATIC = {
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['public/app.js', 'text/javascript; charset=utf-8'],
  '/app.css': ['public/app.css', 'text/css; charset=utf-8'],
  '/vendor/xterm.js': ['node_modules/@xterm/xterm/lib/xterm.js', 'text/javascript'],
  '/vendor/xterm.css': ['node_modules/@xterm/xterm/css/xterm.css', 'text/css'],
  '/vendor/addon-fit.js': ['node_modules/@xterm/addon-fit/lib/addon-fit.js', 'text/javascript'],
  '/vendor/marked.js': ['node_modules/marked/lib/marked.umd.js', 'text/javascript']
};

let PORT = START_PORT;

function hostOk(req) {
  const h = (req.headers.host || '').toLowerCase();
  return h === `127.0.0.1:${PORT}` || h === `localhost:${PORT}`;
}
function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
function readBody(req, limit = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('Corpo muito grande')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

const IGNORE_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.obsidian', '.trash', '.venv', 'venv']);

const server = http.createServer(async (req, res) => {
  try {
    if (!hostOk(req)) { res.writeHead(403); return res.end('Host não permitido'); }
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const p = url.pathname;

    if (STATIC[p] && req.method === 'GET') {
      const [file, type] = STATIC[p];
      let body = await fsp.readFile(path.join(APP_DIR, file));
      if (p === '/') body = Buffer.from(body.toString('utf8').replace('__ORQ_TOKEN__', TOKEN));
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(body);
    }

    if (!p.startsWith('/api/')) { res.writeHead(404); return res.end('Não encontrado'); }
    if (req.headers['x-orq-token'] !== TOKEN) return json(res, 401, { error: 'Token inválido' });

    // --- CLI dos agentes
    if (p === '/api/cli' && req.method === 'POST') {
      const body = await readBody(req);
      try { return json(res, 200, { ok: true, result: await cliAction(body, res) }); }
      catch (e) { return json(res, 400, { error: e.message }); }
    }

    if (p === '/api/meta' && req.method === 'GET') {
      return json(res, 200, { presets: PRESETS, roles: ROLE_PRESETS, platform: process.platform, home: os.homedir(), dataDir: DATA_DIR, version: require('./package.json').version });
    }

    if (p === '/api/workspaces' && req.method === 'GET') return json(res, 200, workspaces);
    if (p === '/api/workspaces' && req.method === 'POST') {
      const b = await readBody(req);
      const dir = path.resolve((b.dir || '').trim().replace(/^~(?=$|[\\/])/, os.homedir()));
      if (!b.dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
        if (b.create && b.dir) fs.mkdirSync(dir, { recursive: true });
        else return json(res, 400, { error: 'Pasta não existe: ' + dir });
      }
      const w = { id: newId('ws'), name: (b.name || path.basename(dir) || 'Workspace').trim(), dir, createdAt: Date.now() };
      workspaces.push(w); saveWorkspaces();
      return json(res, 200, w);
    }
    let m;
    if ((m = p.match(/^\/api\/workspaces\/([\w-]+)$/))) {
      const w = getWs(m[1]);
      if (!w) return json(res, 404, { error: 'Workspace não encontrado' });
      if (req.method === 'PATCH') {
        const b = await readBody(req);
        if (b.name) w.name = String(b.name).trim();
        if (b.dir) {
          const d = path.resolve(b.dir);
          if (!fs.existsSync(d)) return json(res, 400, { error: 'Pasta não existe' });
          w.dir = d;
        }
        saveWorkspaces(); return json(res, 200, w);
      }
      if (req.method === 'DELETE') {
        for (const n of getLayout(w.id).nodes) stopSession(n.id);
        workspaces = workspaces.filter(x => x.id !== w.id); saveWorkspaces();
        try { fs.renameSync(layoutFile(w.id), layoutFile(w.id) + '.removido-' + Date.now()); } catch {}
        layoutCache.delete(w.id);
        return json(res, 200, { ok: true });
      }
    }

    if ((m = p.match(/^\/api\/layout\/([\w-]+)$/))) {
      const w = getWs(m[1]);
      if (!w) return json(res, 404, { error: 'Workspace não encontrado' });
      if (req.method === 'GET') {
        const l = getLayout(w.id);
        // conteúdo atualizado de notas vinculadas a arquivos
        for (const n of l.nodes) if (n.type === 'note' && n.file) n.content = noteContent(w, n);
        return json(res, 200, l);
      }
      if (req.method === 'PUT') {
        const b = await readBody(req);
        if (!Array.isArray(b.nodes) || !Array.isArray(b.edges)) return json(res, 400, { error: 'Layout inválido' });
        const prev = getLayout(w.id);
        const keep = new Set(b.nodes.map(n => n.id));
        for (const n of prev.nodes) if (!keep.has(n.id)) stopSession(n.id);
        setLayout(w.id, { nodes: b.nodes, edges: b.edges, viewport: b.viewport || prev.viewport, savedAt: Date.now() });
        return json(res, 200, { ok: true });
      }
    }

    if (p === '/api/fs' && req.method === 'GET') {
      const w = getWs(url.searchParams.get('ws'));
      if (!w) return json(res, 404, { error: 'Workspace não encontrado' });
      const rel = url.searchParams.get('path') || '';
      const showHidden = url.searchParams.get('hidden') === '1';
      const abs = safeJoin(w.dir, rel);
      const ents = await fsp.readdir(abs, { withFileTypes: true });
      const items = [];
      for (const e of ents) {
        if (!showHidden && (e.name.startsWith('.') || IGNORE_DIRS.has(e.name))) continue;
        const isDir = e.isDirectory();
        let size;
        if (!isDir) { try { size = (await fsp.stat(path.join(abs, e.name))).size; } catch {} }
        items.push({ name: e.name, dir: isDir, size, path: path.posix.join(rel.split(path.sep).join('/'), e.name) });
      }
      items.sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, 'pt-BR', { numeric: true }));
      return json(res, 200, { path: rel, items: items.slice(0, 1000), truncated: items.length > 1000 });
    }

    if (p === '/api/file') {
      const w = getWs(url.searchParams.get('ws'));
      if (!w) return json(res, 404, { error: 'Workspace não encontrado' });
      const abs = safeJoin(w.dir, url.searchParams.get('path') || '');
      if (req.method === 'GET') {
        const st = await fsp.stat(abs);
        if (st.size > 2 * 1024 * 1024) return json(res, 413, { error: 'Arquivo grande demais para pré-visualizar (>2 MB)' });
        const buf = await fsp.readFile(abs);
        const binary = buf.subarray(0, 8000).includes(0);
        return json(res, 200, { binary, size: st.size, content: binary ? '' : buf.toString('utf8') });
      }
      if (req.method === 'PUT') {
        const b = await readBody(req);
        await fsp.writeFile(abs, String(b.content ?? ''));
        return json(res, 200, { ok: true });
      }
    }

    if ((m = p.match(/^\/api\/template\/([\w-]+)$/)) && req.method === 'POST') {
      const w = getWs(m[1]);
      if (!w) return json(res, 404, { error: 'Workspace não encontrado' });
      const l = getLayout(w.id);
      const strip = n => { const c = Object.assign({}, n); if (c.file) delete c.content; delete c.z; return c; };
      fs.mkdirSync(path.join(w.dir, '.orquestra'), { recursive: true });
      writeJsonAtomic(templatePath(w), { version: 1, nodes: l.nodes.map(strip), edges: l.edges.map(e => ({ from: e.from, to: e.to })), viewport: l.viewport });
      return json(res, 200, { ok: true, path: templatePath(w) });
    }

    if (p === '/api/log' && req.method === 'GET') return json(res, 200, messageLog.slice(-200));

    if ((m = p.match(/^\/api\/briefing\/([\w-]+)$/)) && req.method === 'POST') {
      const f = findNode(m[1]);
      if (!f) return json(res, 404, { error: 'Nó não encontrado' });
      deliver(m[1], briefingFor(m[1]), f.node.delivery || 'agent');
      return json(res, 200, { ok: true });
    }

    return json(res, 404, { error: 'Rota não encontrada' });
  } catch (e) {
    return json(res, 500, { error: e.message });
  }
});

// ---------------------------------------------------------------- WebSocket
const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const origin = req.headers.origin || '';
  const originOk = !origin || origin === `http://127.0.0.1:${PORT}` || origin === `http://localhost:${PORT}`;
  if (url.pathname !== '/ws' || url.searchParams.get('t') !== TOKEN || !hostOk(req) || !originOk) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});

wss.on('connection', ws => {
  clients.add(ws);
  ws.on('close', () => clients.delete(ws));
  ws.on('message', raw => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    const id = msg.nodeId;
    try {
      switch (msg.type) {
        case 'attach': {
          const s = sessions.get(id);
          if (s && s.alive) sendTo(ws, { type: 'replay', nodeId: id, data: s.ser.serialize({ scrollback: 2000 }), running: true });
          else sendTo(ws, { type: 'status', nodeId: id, running: false });
          break;
        }
        case 'start': startSession(id, msg); break;
        case 'kill': stopSession(id); break;
        case 'input': { const s = sessions.get(id); if (s && s.alive) s.pty.write(msg.data); break; }
        case 'resize': {
          const s = sessions.get(id);
          const c = Math.max(20, Math.min(500, msg.cols | 0)), r = Math.max(5, Math.min(300, msg.rows | 0));
          if (s && s.alive && (c !== s.cols || r !== s.rows)) { s.cols = c; s.rows = r; s.pty.resize(c, r); s.head.resize(c, r); }
          break;
        }
      }
    } catch (e) {
      sendTo(ws, { type: 'error', nodeId: id, message: e.message });
    }
  });
});

// ---------------------------------------------------------------- start
function listen(port, triesLeft, resolve, reject) {
  PORT = port;
  server.once('error', err => {
    if (err.code === 'EADDRINUSE' && triesLeft > 0) return listen(port + 1, triesLeft - 1, resolve, reject);
    reject(err);
  });
  server.listen(port, '127.0.0.1', () => {
    writeCliWrappers();
    writeJsonAtomic(RUNTIME_FILE, { port: PORT, token: TOKEN, pid: process.pid });
    resolve({ port: PORT, url: `http://127.0.0.1:${PORT}/` });
  });
}
function start() { return new Promise((resolve, reject) => listen(START_PORT, 20, resolve, reject)); }
function stopAll() {
  for (const id of [...sessions.keys()]) stopSession(id);
  try { fs.unlinkSync(RUNTIME_FILE); } catch {}
}
function runningCount() { let c = 0; for (const s of sessions.values()) if (s.alive) c++; return c; }

module.exports = { start, stopAll, runningCount };

if (require.main === module) {
  const shutdown = () => { stopAll(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  start().then(({ url }) => {
    console.log('\n  Orquestra rodando em ' + url);
    console.log('  Dados em ' + DATA_DIR);
    console.log('  Feche esta janela (ou Ctrl+C) para encerrar.\n');
    openBrowser(url);
  }).catch(err => { console.error('[Orquestra] Erro ao abrir a porta:', err.message); process.exit(1); });
}
