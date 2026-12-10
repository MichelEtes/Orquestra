#!/bin/sh
# Orquestra — inicializador para macOS/Linux
set -e
DIR="$(cd "$(dirname "$0")/app" && pwd)"
command -v node >/dev/null 2>&1 || { echo "Node.js não encontrado. Instale em https://nodejs.org"; exit 1; }
cd "$DIR"
if ! cmp -s package.json node_modules/.orq-instalado 2>/dev/null; then
  echo "Instalando dependências..."
  npm install --omit=dev --no-audit --no-fund
  cp package.json node_modules/.orq-instalado
fi
exec node server.js
