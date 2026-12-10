#!/usr/bin/env node
'use strict';
// orq — CLI interna do Orquestra para comunicação entre agentes conectados no canvas.
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const HELP = `orq — fale com os nós conectados a você no Orquestra

  orq whoami                         quem sou eu, meu papel e workspace
  orq peers                          nós conectados a mim (agentes e notas)
  orq briefing                       texto de contexto (papel + conexões)
  orq ask <nome> <mensagem>          delega e ESPERA a resposta (padrão 110 s)
        --timeout <seg>              tempo máximo de espera
        --no-wait                    só envia; a resposta chega colada no seu terminal
                                     Se o tempo esgotar, a resposta também chega colada.
  orq send <nome> <mensagem>         envia sem esperar resposta
  orq broadcast <mensagem>           envia para todos os agentes conectados
  orq reply <id> <resposta>          responde a um pedido recebido (#id)
  orq wait <id>                      espera a resposta de um pedido enviado
  orq read <nome> [--lines N]        lê a tela de um agente ou o texto de uma nota
  orq note <nota>                    lê uma nota conectada
  orq note-write <nota> <texto>      acrescenta texto à nota (--replace substitui)
  orq inbox                          mensagens recebidas neste terminal

  Use "-" no lugar do texto para ler do stdin:  type plano.md | orq send Codex -
  <nome> pode ser o título do nó, o nome do papel ou o id.`;

function die(msg, code = 1) { process.stderr.write('orq: ' + msg + '\n'); process.exit(code); }

let URL_ = process.env.ORQ_URL, TOKEN = process.env.ORQ_TOKEN;
const FROM = process.env.ORQ_NODE;
if (!URL_ || !TOKEN) {
  try {
    const rt = JSON.parse(fs.readFileSync(path.join(process.env.ORQ_DATA || path.join(os.homedir(), '.orquestra'), 'runtime.json'), 'utf8'));
    URL_ = URL_ || `http://127.0.0.1:${rt.port}`; TOKEN = TOKEN || rt.token;
  } catch {}
}

function call(action, args) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ from: FROM, action, args });
    const u = new URL('/api/cli', URL_);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'X-Orq-Token': TOKEN } }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', c => data += c);
      res.on('end', () => {
        let j; try { j = JSON.parse(data); } catch { return reject(new Error('Resposta inválida do servidor')); }
        if (j.error) reject(new Error(j.error)); else resolve(j.result);
      });
    });
    req.setTimeout(0);
    req.on('error', e => reject(new Error('Não consegui falar com o Orquestra (' + e.message + '). O app está aberto?')));
    req.end(body);
  });
}

function readStdin() {
  return new Promise(resolve => {
    let d = ''; process.stdin.setEncoding('utf8');
    process.stdin.on('data', c => d += c); process.stdin.on('end', () => resolve(d.trim()));
  });
}

function parse(argv) {
  const flags = {}; const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-wait') flags.wait = false;
    else if (a === '--replace') flags.replace = true;
    else if (a === '--timeout' || a === '--lines') flags[a.slice(2)] = argv[++i];
    else pos.push(a);
  }
  return { flags, pos };
}

(async () => {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') { console.log(HELP); return; }
  if (!URL_ || !TOKEN) die('Orquestra não está rodando.');
  if (!FROM) die('Este terminal não foi aberto pelo Orquestra (ORQ_NODE ausente).');
  const { flags, pos } = parse(rest);
  const textFrom = async (arr) => {
    let t = arr.join(' ');
    if (t === '-' || (!t && !process.stdin.isTTY)) t = await readStdin();
    if (!t) die('Mensagem vazia.');
    return t;
  };
  try {
    switch (cmd) {
      case 'whoami': {
        const r = await call('whoami', {});
        console.log(`Nó: ${r.title} (${r.id})`);
        console.log(`Workspace: ${r.workspace.name} — ${r.workspace.dir}`);
        if (r.role && r.role.name) { console.log(`Papel: ${r.role.name}`); if (r.role.instructions) console.log(r.role.instructions); }
        else console.log('Papel: (nenhum definido)');
        break;
      }
      case 'peers': {
        const r = await call('peers', {});
        if (!r.length) { console.log('Nenhum nó conectado. Ligue nós no canvas arrastando a bolinha da borda.'); break; }
        for (const p of r) {
          const st = p.type === 'terminal' ? (p.running ? 'rodando' : 'parado') : 'nota';
          console.log(`- ${p.title}${p.role ? '  [' + p.role + ']' : ''}  (${st}, id ${p.id})`);
        }
        break;
      }
      case 'briefing': console.log((await call('briefing', {})).text); break;
      case 'send': {
        const [to, ...m] = pos; const r = await call('send', { to, text: await textFrom(m) });
        console.log(`Enviado para ${r.delivered} (#${r.id}).`); break;
      }
      case 'broadcast': {
        const r = await call('broadcast', { text: await textFrom(pos) });
        console.log(r.delivered.length ? 'Enviado para: ' + r.delivered.join(', ') : 'Nenhum agente conectado rodando.'); break;
      }
      case 'ask': {
        const [to, ...m] = pos;
        const text = await textFrom(m);
        if (flags.wait !== false) process.stderr.write(`orq: aguardando resposta de "${to}"...\n`);
        const r = await call('ask', { to, text, timeout: flags.timeout, wait: flags.wait });
        if (r.timeout) die(`Ainda sem resposta para o pedido #${r.id}. Quando chegar, ela será colada neste terminal como "[orq #${r.id}] Resposta". Também dá para esperar mais com "orq wait ${r.id}".`, 2);
        if (r.waiting === false) { console.log(`Pedido #${r.id} enviado para ${r.delivered}. A resposta será colada neste terminal (ou use "orq wait ${r.id}").`); break; }
        console.log(`Resposta de ${r.from} (#${r.id}):\n${r.reply}`);
        break;
      }
      case 'wait': {
        const r = await call('wait', { id: pos[0], timeout: flags.timeout });
        if (r.timeout) die(`Ainda sem resposta para #${r.id}.`, 2);
        console.log(r.reply); break;
      }
      case 'reply': {
        const [id, ...m] = pos;
        if (!id) die('Informe o id do pedido: orq reply <id> <resposta>');
        await call('reply', { id: id.replace(/^#/, ''), text: await textFrom(m) });
        console.log(`Resposta enviada para o pedido #${id.replace(/^#/, '')}.`); break;
      }
      case 'read': console.log((await call('read', { to: pos[0], lines: flags.lines })).text); break;
      case 'note': console.log((await call('note', { to: pos[0] })).text); break;
      case 'note-write': {
        const [to, ...m] = pos;
        await call('note-write', { to, text: await textFrom(m), replace: !!flags.replace });
        console.log(`Nota "${to}" atualizada.`); break;
      }
      case 'inbox': {
        const r = await call('inbox', {});
        if (!r.length) console.log('Nada recebido ainda.');
        for (const m of r) console.log(`#${m.id} [${m.kind}] de ${m.from}: ${m.text}`);
        break;
      }
      default: die(`Comando desconhecido "${cmd}". Rode "orq help".`);
    }
  } catch (e) { die(e.message); }
})();
