'use strict';
// Orquestra — janela de aplicativo (Electron). Sobe o servidor local e mostra a interface.
const path = require('path');
const { app, BrowserWindow, Menu, shell, dialog } = require('electron');

process.env.ORQ_NO_OPEN = '1';
// Mantém a janela sempre redesenhando: terminais de agentes precisam atualizar mesmo
// quando a janela está atrás de outra, minimizada ou sendo capturada.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.setAppUserModelId('com.etes.orquestra'); // agrupa a janela com o atalho fixado na barra de tarefas

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let win = null;
  let server = null;
  let quitting = false;

  const icon = path.join(__dirname, 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png');

  function createWindow(url) {
    win = new BrowserWindow({
      width: 1500, height: 940, minWidth: 900, minHeight: 560,
      backgroundColor: '#0f1115', title: 'Orquestra', icon, show: false,
      autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false }
    });
    win.once('ready-to-show', () => { win.maximize(); win.show(); });
    win.loadURL(url);

    // links (ex.: dentro das notas) abrem no navegador externo
    win.webContents.setWindowOpenHandler(({ url: u }) => { if (/^https?:/i.test(u)) shell.openExternal(u); return { action: 'deny' }; });
    win.webContents.on('will-navigate', (e, u) => { if (!u.startsWith(url)) { e.preventDefault(); if (/^https?:/i.test(u)) shell.openExternal(u); } });

    // atalhos que o menu padrão daria
    win.webContents.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown') return;
      const ctrl = input.control || input.meta;
      if (input.key === 'F5' || (ctrl && !input.shift && input.code === 'KeyR')) { e.preventDefault(); win.webContents.reload(); }
      else if (input.key === 'F12' || (ctrl && input.shift && input.code === 'KeyI')) { e.preventDefault(); win.webContents.toggleDevTools(); }
      else if (input.key === 'F11') { e.preventDefault(); win.setFullScreen(!win.isFullScreen()); }
      else if (ctrl && (input.key === '=' || input.key === '+')) { e.preventDefault(); win.webContents.setZoomLevel(win.webContents.getZoomLevel() + 0.5); }
      else if (ctrl && input.key === '-') { e.preventDefault(); win.webContents.setZoomLevel(win.webContents.getZoomLevel() - 0.5); }
    });

    win.on('close', e => {
      if (quitting) return;
      const n = server.runningCount();
      if (!n) return;
      const r = dialog.showMessageBoxSync(win, {
        type: 'question', buttons: ['Fechar e encerrar', 'Cancelar'], defaultId: 1, cancelId: 1,
        title: 'Fechar o Orquestra',
        message: n === 1 ? 'Há 1 terminal rodando.' : `Há ${n} terminais rodando.`,
        detail: 'Fechar o Orquestra encerra os agentes. O layout fica salvo e você pode iniciá-los de novo depois.'
      });
      if (r === 1) e.preventDefault();
    });
    win.on('closed', () => { win = null; });
  }

  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    try {
      server = require('./server.js');
      const { url } = await server.start();
      createWindow(url);
    } catch (err) {
      dialog.showErrorBox('Orquestra', 'Não foi possível iniciar o servidor local:\n\n' + (err && err.stack || err));
      app.quit();
    }
  });

  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => {
    try { server && server.stopAll(); } catch {}
    app.quit();
  });
}
