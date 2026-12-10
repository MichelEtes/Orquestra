@echo off
setlocal
chcp 65001 >nul
title Orquestra

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js nao foi encontrado.
  echo  Instale a versao LTS em https://nodejs.org e rode este arquivo de novo.
  echo.
  pause
  exit /b 1
)

rem O codigo fica no vault, mas roda a partir de %LOCALAPPDATA%\Orquestra
rem para que a pasta node_modules nao seja sincronizada pelo OneDrive nem indexada pelo Obsidian.
set "SRC=%~dp0app"
set "DST=%LOCALAPPDATA%\Orquestra"

robocopy "%SRC%" "%DST%" /MIR /XD node_modules /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 (
  echo Falha ao copiar o app para "%DST%".
  pause
  exit /b 1
)

cd /d "%DST%"
fc /b package.json node_modules\.orq-instalado >nul 2>nul
if errorlevel 1 (
  echo Instalando dependencias ^(so na primeira vez ou quando o app muda^)...
  call npm install --omit=dev --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo  A instalacao falhou. Veja a mensagem acima.
    pause
    exit /b 1
  )
  copy /y package.json node_modules\.orq-instalado >nul
)

node server.js
echo.
echo O Orquestra foi encerrado.
pause
