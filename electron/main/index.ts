import { app, BrowserWindow, Menu, shell } from 'electron';
import path from 'node:path';
import { AppController } from './appController';
import { registerIpc } from './ipc';
import { defaultDataRoot } from './services/paths';

const isMock = process.argv.includes('--mock') || process.env.LOCACODE_MOCK === '1';
const rendererUrl = process.env.LOCACODE_RENDERER_URL ?? process.env.VITE_DEV_SERVER_URL;

let controller: AppController | undefined;
let mainWindow: BrowserWindow | undefined;

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0b0f14',
    title: 'LocaCode',
    ...(app.isPackaged ? {} : { icon: path.join(app.getAppPath(), 'build', 'icon.png') }),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      // The Browser panel is a single, sandboxed <webview>. Guest permissions stay off.
      webviewTag: true,
    },
  });

  window.webContents.on('will-attach-webview', (_event, webPreferences) => {
    // The guest is untrusted page content: no preload, no Node, no privileged preferences.
    delete (webPreferences as { preload?: string }).preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.webSecurity = true;
  });

  window.webContents.on('did-attach-webview', (_event, guest) => {
    controller?.attachBrowserGuest(guest);
  });

  window.once('ready-to-show', () => window.show());
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (rendererUrl && url.startsWith(rendererUrl)) return;
    if (url.startsWith('file://')) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  });

  if (rendererUrl) {
    void window.loadURL(rendererUrl);
  } else {
    void window.loadFile(path.join(__dirname, '..', '..', '..', 'dist', 'index.html'));
  }
  return window;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    // A desktop app should not show Electron's default File/Edit/View/Help menu bar.
    Menu.setApplicationMenu(null);
    controller = new AppController({
      mock: isMock,
      dataRoot: defaultDataRoot(),
    });
    try {
      await controller.init();
    } catch (error) {
      console.error('LocaCode failed to initialize:', error);
    }
    registerIpc(controller);
    mainWindow = createWindow();
    mainWindow.setMenuBarVisibility(false);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  // A loading model must never outlive the window that started it.
  app.on('before-quit', () => {
    void controller?.shutdown();
  });
}
