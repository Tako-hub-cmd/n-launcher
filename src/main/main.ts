import { app, BrowserWindow, Menu, session } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Flow } from './flow';
import { registerIpc } from './ipc';
import { devSamples, getScenario, mockService, setScenario } from '../mock/scenario';
import { cleanOrphanedBuilds, loadSettings } from './storage';
import networkConfig from '../../loader/api/network.json';

// Only an unpackaged build is a dev build. No CLI flag can turn dev mode on in a shipped app.
const isDev = !app.isPackaged;

// Transparent margin around the 1000×620 surface so the CSS shadow has room to render.
const SHADOW = 12;
const WIDTH = 1000;
const HEIGHT = 620;

const indexPath = path.join(__dirname, '..', 'renderer', 'index.html');
const indexUrl = pathToFileURL(indexPath).href;

// The fuses disable --inspect, but Chromium's own debugging switches are not covered by any fuse.
// A shipped build refuses to start with them rather than expose the renderer to CDP.
const FORBIDDEN_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-allow-origins', 'inspect', 'inspect-brk', 'js-flags'];
if (app.isPackaged && FORBIDDEN_SWITCHES.some(s => app.commandLine.hasSwitch(s))) {
  app.exit(1);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

app.enableSandbox();

// Guards for every webContents that could ever exist, not just the main window.
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-navigate', (event, url) => {
    if (url !== indexUrl) event.preventDefault();
  });
  contents.on('will-redirect', (event, url) => {
    if (url !== indexUrl) event.preventDefault();
  });
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
});

function lockDownSession(apiHost: string): void {
  const ses = session.defaultSession;

  ses.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);

  // Allow only local files, DevTools, and HTTPS to the single configured API host.
  // Every other destination is cancelled and logged.
  // URL.hostname is used so port variations (:8787), missing paths, and userinfo
  // are all handled correctly without false positives from prefix matching.
  ses.webRequest.onBeforeRequest((details, callback) => {
    const { url } = details;
    let allowed = url.startsWith('file://') || url.startsWith('devtools://');
    if (!allowed) {
      try {
        const parsed = new URL(url);
        allowed = parsed.protocol === 'https:' && parsed.hostname === apiHost;
      } catch { /* malformed URL — deny */ }
    }
    if (!allowed) console.warn(`[netz-sperre] blockiert: ${url}`);
    callback({ cancel: !allowed });
  });
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: WIDTH + SHADOW * 2,
    height: HEIGHT + SHADOW * 2,
    useContentSize: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    show: false,
    title: 'N Launcher',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      devTools: isDev,
    },
  });

  if (isDev) {
    win.webContents.on('before-input-event', (_e, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
    });
  }

  win.once('ready-to-show', () => win.show());
  return win;
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  lockDownSession(networkConfig.apiHost);

  cleanOrphanedBuilds(loadSettings().lastBuild ?? null);

  const win = createWindow();
  const flow = new Flow(mockService, isDev, getScenario(), isDev ? devSamples : null);
  const dispose = registerIpc(win, flow, indexUrl, isDev ? setScenario : null);

  win.webContents.once('did-finish-load', () => void flow.start());
  win.on('closed', dispose);
  void win.loadFile(indexPath);

  app.on('second-instance', () => {
    if (win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  // Graceful shutdown: cancel any in-flight operation before the process exits.
  // The named-mutex single-instance lock is released automatically by Electron on exit.
  app.on('before-quit', () => {
    dispose();
    // Allow renderer to drain before the window closes.
    if (!win.isDestroyed()) win.close();
  });
});

app.on('window-all-closed', () => app.quit());
