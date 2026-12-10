import { app, BrowserWindow, Menu, net, powerMonitor, session, shell } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Flow } from './flow';
import { registerIpc } from './ipc';
import { log } from './logger';
import { devSamples, getScenario, mockService, setScenario } from '../mock/scenario';
import { cleanOrphanedBuilds, loadSettings } from './storage';
import networkConfig from '../../loader/api/network.json';
import { createApi } from './api';
import { createWorkerService } from './service';
import { computeHwid } from './hardware';
import { sweepOrphanRunDirs } from './payload';
import type { LauncherService } from '../types';

// Only an unpackaged build is a dev build. No CLI flag can turn dev mode on in a shipped app.
const isDev = !app.isPackaged;

// Strip query and fragment before logging a URL — query strings can carry signed tokens.
function safeLogUrl(raw: string): string {
  try {
    const { origin, pathname } = new URL(raw);
    return origin + pathname;
  } catch {
    return raw.slice(0, 200);
  }
}

// Transparent margin around the 1000×620 surface so the CSS shadow has room to render.
const SHADOW = 12;
const QUIT_CLEANUP_MS = 3000;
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

// A second copy exits at once: app.quit() alone would still let whenReady() below run a while.
const isPrimary = app.requestSingleInstanceLock();
if (!isPrimary) {
  app.exit(0);
}

// Last line of defence: a bug in an async path must never crash the launcher silently or leave
// a decrypted payload behind. Logged by name only (messages can carry request data).
process.on('unhandledRejection', reason => {
  log('error', 'unhandled rejection', { name: reason instanceof Error ? reason.name : typeof reason });
});
process.on('uncaughtException', err => {
  log('error', 'uncaught exception', { name: err.name });
});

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

function isApiUrl(url: string, apiHost: string, allowedPort: string): boolean {
  try {
    const u = new URL(url);
    // allowedPort === '' → standard port (443) only.
    // allowedPort !== '' → also allows that explicit port (e.g. '8787' for wrangler dev).
    // The guard on allowedPort !== '' prevents an empty string from acting as a wildcard.
    const portOk = u.port === '' || (allowedPort !== '' && u.port === allowedPort);
    return u.protocol === 'https:' && u.hostname === apiHost && portOk;
  } catch { return false; }
}

// The profile picture: main loads it (service.loadAvatar) and hands the renderer a data: URI.
// Only these two path shapes on Discord's CDN, nothing else there.
const AVATAR_URL = /^https:\/\/cdn\.discordapp\.com\/(avatars\/\d{1,20}\/(a_)?[0-9a-f]{32}\.png\?size=64|embed\/avatars\/[0-5]\.png)$/;

function lockDownSession(apiHost: string, allowedPort: string): void {
  const ses = session.defaultSession;

  ses.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);

  ses.webRequest.onBeforeRequest((details, callback) => {
    const { url } = details;
    const allowed =
      url.startsWith('file://') ||
      url.startsWith('devtools://') ||
      url.startsWith('data:image/png;base64,') ||
      AVATAR_URL.test(url) ||
      isApiUrl(url, apiHost, allowedPort);
    if (!allowed) log('warn', 'netz-sperre: blockiert', { url: safeLogUrl(url) });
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

function bringToFront(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  // Windows denies focus to a background app and only flashes the taskbar; a moment of
  // always-on-top still lifts the launcher above the browser.
  win.setAlwaysOnTop(true);
  win.focus();
  win.setAlwaysOnTop(false);
}

/**
 * Login and guild check go to the Worker; download/waitForTarget/launch use PayloadManager.
 * NEXUS_SERVICE=mock keeps a dev build fully offline (smoke test); a shipped build ignores it.
 * Returns { service, dispose } so before-quit can clean up any active PayloadManager.
 */
function createService(win: BrowserWindow): { service: LauncherService; dispose: () => Promise<void>; resume: () => void } {
  if (isDev && process.env['NEXUS_SERVICE'] === 'mock') {
    return { service: mockService, dispose: async () => {}, resume: () => {} };
  }
  const { apiHost, allowedPort } = networkConfig;
  // net.fetch runs through the default session, so lockDownSession's host gate applies to it too.
  const fetchFn = (url: string, init?: RequestInit) => net.fetch(url, init);
  const apiBase = `https://${apiHost}${allowedPort ? `:${allowedPort}` : ''}`;
  const api = createApi(apiBase, fetchFn);
  return createWorkerService(mockService, {
    api,
    fetchFn,
    apiBase,
    openExternal: url => shell.openExternal(url),
    focusApp: () => bringToFront(win),
    hwid: async () => {
      const h = await computeHwid();
      return h.ok ? h.value.hash : null;
    },
  });
}

app.whenReady().then(() => {
  if (!isPrimary) return;
  Menu.setApplicationMenu(null);
  lockDownSession(networkConfig.apiHost, networkConfig.allowedPort);

  cleanOrphanedBuilds(loadSettings().lastBuild ?? null);
  // Sweep decrypted payloads from crashed previous sessions (no current sessionId yet).
  sweepOrphanRunDirs();

  const win = createWindow();
  const { service, dispose: disposeService, resume } = createService(win);
  // After sleep: renew the session at once and give the payload a fresh heartbeat window.
  powerMonitor.on('resume', resume);
  const flow = new Flow(service, isDev, getScenario(), isDev ? devSamples : null, log);
  const disposeIpc = registerIpc(win, flow, indexUrl, isDev ? setScenario : null);

  win.webContents.once('did-finish-load', () => void flow.start());
  win.on('closed', disposeIpc);
  void win.loadFile(indexPath);

  app.on('second-instance', () => bringToFront(win));

  // Graceful shutdown: await session revoke before the process exits.
  // isQuitting prevents the quit loop: app.quit() re-fires before-quit, so the guard exits early.
  let isQuitting = false;
  app.on('before-quit', (event) => {
    if (isQuitting) return;
    isQuitting = true;
    event.preventDefault();
    disposeIpc();
    // Cleanup (kill the payload, delete its file) gets at most 3 s: a hanging network call
    // must not keep the launcher from closing.
    const capped = Promise.race([
      disposeService().catch(() => undefined),
      new Promise<void>(r => setTimeout(r, QUIT_CLEANUP_MS)),
    ]);
    void capped.finally(() => {
      if (!win.isDestroyed()) win.close();
      app.quit();
    });
  });
});

app.on('window-all-closed', () => app.quit());
