# Orquestra v1

Painel local para montar e orquestrar agentes de IA de linha de comando (Claude Code, Codex, Gemini CLI, OpenCode ou qualquer comando) num canvas infinito, com terminais reais, notas, conexões e delegação entre agentes. Inspirado no Maestri.

Tudo roda no seu PC em `127.0.0.1`. Sem conta, sem nuvem, sem CDN: as bibliotecas da interface são servidas da própria pasta do app.

## Como abrir

1. Precisa do **Node.js LTS** instalado (https://nodejs.org).
2. Dê dois cliques em **`iniciar.bat`**.
   - Na primeira vez ele copia o app para `%LOCALAPPDATA%\Orquestra` e roda `npm install` (uns segundos).
   - O navegador padrão abre sozinho em `http://127.0.0.1:7777`.
3. Para encerrar, feche a janela preta (ou Ctrl+C nela). Os terminais param junto.

O código-fonte fica aqui no vault (pasta `app/`), mas o app roda de `%LOCALAPPDATA%\Orquestra` para o `node_modules` não ir para o OneDrive nem aparecer no Obsidian. Se você editar algo em `app/`, é só rodar o `iniciar.bat` de novo.

Os dados (workspaces e layouts) ficam em `%USERPROFILE%\.orquestra`.

## O que tem na v1

| Recurso | Como usar |
|---|---|
| Canvas 2D infinito com layout salvo | arraste o fundo para mover, roda do mouse para zoom. Tudo é salvo automaticamente por workspace. |
| Terminais PTY nativos | `+ Terminal` → Shell, Claude Code, Codex, Gemini CLI, OpenCode ou comando próprio. Abre o PowerShell e roda o comando dentro dele. |
| Workspaces ligados a pastas | `+ Workspace` → nome + caminho da pasta. Os terminais abrem nela. |
| Notas Markdown fixadas | `+ Nota` ou duplo clique no fundo. Duplo clique na nota para editar, clique fora para salvar. |
| Conexões visuais | arraste a bolinha da borda de um nó até outro. Clique na linha e no × para desfazer. |
| Comunicação entre agentes | comando `orq` dentro de qualquer terminal (veja abaixo). Só nós conectados conversam. |
| Papéis por nó | clique em `+ papel` no cabeçalho. Tem modelos (Coordenador, Executor, Revisor, Pesquisador, Documentador) ou papel próprio. |
| Árvore de arquivos | botão `Arquivos` (Ctrl+B). Clique para ver, arraste para o canvas para fixar como nota, botão direito numa pasta para abrir um terminal nela. |
| Painel de mensagens | botão `Mensagens` (Ctrl+J) mostra os pedidos e respostas entre agentes. As linhas piscam quando passa mensagem. |

## Comunicação entre agentes (`orq`)

Cada terminal aberto pelo Orquestra tem o comando `orq` no PATH:

```
orq peers                          quem está conectado a mim
orq whoami                         meu nome, papel e workspace
orq ask Codex "revise o arquivo X" delega e espera a resposta (até ~2 min)
orq ask Codex "..." --no-wait      só envia; a resposta chega colada no meu terminal
orq reply 7 "feito, mudei Y"       responde ao pedido #7
orq send Revisor "..."             manda sem esperar resposta
orq broadcast "..."                manda para todos os agentes conectados
orq read Codex --lines 80          lê a tela de outro agente
orq note Plano                     lê uma nota conectada
orq note-write Plano "- item"      acrescenta na nota (--replace substitui)
```

O destino pode ser o nome do nó, o nome do papel ou o id. A mensagem chega no terminal de destino colada como `[orq #id] Pedido de ...`, e o agente responde com `orq reply`.

**Fluxo sugerido:**
1. Crie um Claude Code com papel *Coordenador* e um Codex com papel *Executor*. Conecte os dois e ligue uma nota "Plano" ao coordenador.
2. Em cada um, use `⋯ → Enviar briefing ao agente`. Isso cola um texto explicando o papel, quem está conectado e como usar o `orq`.
3. Peça ao coordenador o objetivo. Ele delega com `orq ask Executor ...` e o executor responde com `orq reply`.

**Ajustes nos agentes:**
- *Claude Code* vai pedir permissão para rodar `orq`. Para liberar de vez, adicione `Bash(orq:*)` nas permissões permitidas.
- *Codex*: o sandbox padrão pode bloquear rede, e o `orq` fala com `127.0.0.1`. Se der erro de conexão, rode o Codex com acesso à rede liberado (por exemplo `sandbox_workspace_write.network_access = true` no `config.toml`).
- Se a mensagem colada não for enviada num CLI específico, abra `⋯ → Configurar terminal` e troque "Como receber mensagens" para *digita a mensagem*.

## Atalhos

`F` enquadrar tudo · `0` zoom 100% · `Delete` excluir seleção · `Alt` ao arrastar encaixa na grade · `Ctrl+Shift+C/V` copiar/colar no terminal · `?` ajuda.

## Limitações conhecidas da v1

- Os processos vivem enquanto o servidor estiver aberto. Fechar o `iniciar.bat` encerra os terminais; o layout volta, mas os agentes precisam ser iniciados de novo (botão ▶).
- Com zoom diferente de 100%, a seleção de texto com o mouse no terminal pode ficar desalinhada. Use ⤢ (foco em 100%) para selecionar.
- Notas fixadas a partir de `.md`/`.txt` ficam vinculadas ao arquivo e salvam nele. Arquivos de código viram uma cópia somente leitura.
- Nós MCP e chamadas diretas a APIs de IA ainda não existem como tipo de nó: por enquanto, entram via os próprios CLIs (ex.: o Claude Code já conectado ao seu MCP Central).
