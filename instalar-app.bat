@echo off
setlocal
chcp 65001 >nul
title Instalar Orquestra
set "ZIP=%~dp0Orquestra-win64.zip"
set "DST=%LOCALAPPDATA%\Programs\Orquestra"

if not exist "%ZIP%" (
  echo Nao encontrei "%ZIP%".
  pause
  exit /b 1
)

echo.
echo  Instalando o Orquestra em:
echo  %DST%
echo.
taskkill /im Orquestra.exe /f >nul 2>nul
timeout /t 1 /nobreak >nul
if exist "%DST%" rmdir /s /q "%DST%"
mkdir "%DST%"
tar -xf "%ZIP%" -C "%DST%" --strip-components=1
if errorlevel 1 (
  echo Falha ao extrair o app.
  pause
  exit /b 1
)

echo  Criando atalhos na Area de Trabalho e no menu Iniciar...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s = New-Object -ComObject WScript.Shell; $dst = Join-Path $env:LOCALAPPDATA 'Programs\Orquestra'; foreach ($p in @([Environment]::GetFolderPath('Desktop'), (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'))) { $l = $s.CreateShortcut((Join-Path $p 'Orquestra.lnk')); $l.TargetPath = (Join-Path $dst 'Orquestra.exe'); $l.WorkingDirectory = $dst; $l.IconLocation = (Join-Path $dst 'Orquestra.exe') + ',0'; $l.Description = 'Orquestra'; $l.Save() }"

echo.
echo  Pronto! Abrindo o Orquestra...
start "" "%DST%\Orquestra.exe"
timeout /t 3 /nobreak >nul
