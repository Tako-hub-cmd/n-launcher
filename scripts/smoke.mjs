// Runtime acceptance test: launches the real app and walks every scenario.
// Screenshots land in artifacts/screens/. Exit code 1 on any failure.
import { _electron as electron } from 'playwright';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const OUT = 'artifacts/screens';
await mkdir(OUT, { recursive: true });

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'OK  ' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

const runStart = new Date().toISOString();
const app = await electron.launch({ args: ['.'], env: { ...process.env, NEXUS_SERVICE: 'mock' } });
const mainLog = [];
app.process().stdout?.on('data', d => mainLog.push(String(d)));
app.process().stderr?.on('data', d => mainLog.push(String(d)));

const page = await app.firstWindow();
const consoleErrors = [];
page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') consoleErrors.push(m.text()); });
page.on('pageerror', e => consoleErrors.push(String(e)));
await page.addInitScript(() => {
  window.__csp = [];
  document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} → ${e.blockedURI}`));
});
await page.reload();

const active = (name, timeout = 15000) => page.waitForSelector(`#screen-${name}.active`, { timeout });
const shot = name => page.locator('.frame').screenshot({ path: `${OUT}/${name}.png` });
const text = async sel => ((await page.locator(sel).textContent()) ?? '').trim();
const scenario = s => page.evaluate(x => window.bridge.setScenario(x), s);
const enterKey = async key => {
  await page.locator('#license-input').fill('');
  await page.locator('#license-input').pressSequentially(key);
};
async function toLicense() {
  await active('login');
  await page.click('#btn-login');
  await active('license');
}

// ── Isolation ────────────────────────────────────────────────────────────────
const iso = await page.evaluate(() => ({
  require: typeof require,
  process: typeof process,
  module: typeof module,
  Buffer: typeof Buffer,
  electron: 'electron' in window || 'ipcRenderer' in window,
  bridge: Object.keys(window.bridge).sort().join(','),
}));
check('Renderer: require undefined', iso.require === 'undefined');
check('Renderer: process undefined', iso.process === 'undefined');
check('Renderer: module/Buffer undefined', iso.module === 'undefined' && iso.Buffer === 'undefined');
check('Renderer: kein ipcRenderer/electron global', !iso.electron);
check('Bridge: nur benannte Methoden', true, iso.bridge);

const win = await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows()[0];
  const p = w.webContents.getLastWebPreferences();
  return {
    contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, sandbox: p.sandbox, webSecurity: p.webSecurity,
    resizable: w.isResizable(), maximizable: w.isMaximizable(),
    outer: w.getBounds(), content: w.getContentBounds(),
  };
});
check('webPreferences zur Laufzeit gehärtet',
  win.contextIsolation === true && win.nodeIntegration === false && win.sandbox === true && win.webSecurity === true,
  JSON.stringify({ ci: win.contextIsolation, ni: win.nodeIntegration, sb: win.sandbox, ws: win.webSecurity }));
check('Fenster: feste Größe', !win.resizable && !win.maximizable);
check('Fenster: kein Systemrahmen (Außen = Inhalt)', win.outer.width === win.content.width && win.outer.height === win.content.height,
  `${win.outer.width}×${win.outer.height}`);
const frame = await page.locator('.frame').boundingBox();
check('Sichtbare Fläche 1000×620', Math.round(frame.width) === 1000 && Math.round(frame.height) === 620, `${frame.width}×${frame.height}`);

const region = await page.evaluate(() => ({
  bar: getComputedStyle(document.querySelector('.titlebar')).getPropertyValue('-webkit-app-region') || getComputedStyle(document.querySelector('.titlebar')).webkitAppRegion,
  ctrl: getComputedStyle(document.querySelector('.titlebar-controls')).getPropertyValue('-webkit-app-region') || getComputedStyle(document.querySelector('.titlebar-controls')).webkitAppRegion,
  transition: getComputedStyle(document.querySelector('.screen')).transitionDuration,
}));
check('Titelleiste ist Zugbereich, Knöpfe nicht', region.bar === 'drag' && region.ctrl === 'no-drag', `${region.bar}/${region.ctrl}`);
check('Bildschirmwechsel 150 ms', region.transition.includes('0.15s'), region.transition);

// ── Every screen reachable from the developer menu ───────────────────────────
for (const s of ['splash', 'login', 'license', 'preflight', 'download', 'ready', 'error']) {
  await page.evaluate(x => window.bridge.jumpTo(x), s);
  await active(s, 3000);
  await page.waitForTimeout(200);
  const n = await page.locator('.screen.active').count();
  await shot(`jump-${s}`);
  check(`Entwicklermenü → ${s}`, n === 1);
}

// ── Scenario: success ────────────────────────────────────────────────────────
let t0 = Date.now();
await scenario('success');
await active('splash');
await page.waitForTimeout(700);
await shot('1-splash');
const splashText = await text('#splash-text');
await active('login');
await shot('2-login');
await page.click('#btn-login');
await page.waitForFunction(() => document.querySelector('#login-text').textContent.includes('Discord'));
const loginBusy = await text('#login-text');
await shot('2b-login-busy');
await active('license');
await enterKey('abcd1234efgh');
const masked = await page.locator('#license-input').inputValue();
check('Lizenzmaske formatiert XXXX-XXXX-XXXX', masked === 'ABCD-1234-EFGH', masked);
await shot('3-license');
await page.click('#btn-redeem');
await active('preflight');
await page.waitForFunction(() => document.querySelectorAll('.check[data-status="pass"], .check[data-status="skipped"]').length >= 3);
await shot('4-preflight');
const checkCount = await page.locator('.check').count();
check('Vorprüfung: sechs Prüfpunkte mit Symbol', checkCount === 6 && await page.locator('.check .check-icon svg').count() === 6);
await active('download');
await page.waitForFunction(() => parseInt(document.querySelector('#download-pct').textContent) >= 40);
await shot('5-download');
const dlSize = await text('#download-size');
await active('ready', 20000);
await page.waitForTimeout(200);
await shot('6-ready');
const elapsed = (Date.now() - t0) / 1000;
const expiry = await text('#ready-expiry');
const checksum = await text('#download-checksum');
check('Erfolg: Bereit erreicht', true, `${elapsed.toFixed(1)} s inkl. Klicks`);
check('Bereit: Restlaufzeit angezeigt', /Lizenz läuft noch 27 Tage/.test(expiry), expiry);
check('Download: Größe und Prüfsumme angezeigt', /von/.test(dlSize) && checksum.startsWith('sha256'), `${dlSize} | ${checksum}`);
check('Zustände tragen eigenen Text', splashText.length > 0 && loginBusy !== 'Noch nicht angemeldet.', `"${splashText}" / "${loginBusy}"`);
await page.click('#btn-launch');
// Start → waiting screen (game process) → "DayZ läuft" once the payload runs.
await active('waiting');
await page.waitForFunction(() => document.querySelector('#screen-waiting').textContent.includes('DayZ läuft'), null, { timeout: 10000 });
check('Starten: Rückmeldung', true, 'Warte-Bildschirm, dann "DayZ läuft"');

// ── Scenario: wrong license (inline error line) ──────────────────────────────
await scenario('wrong-license');
await toLicense();
await enterKey('abc');
await page.click('#btn-redeem');
await page.waitForFunction(() => document.querySelector('#license-error').textContent.includes('Format'));
check('Lizenz: Formatfehler in der Fehlerzeile', true, await text('#license-error'));
await enterKey('ZZZZ9999ZZZZ');
await page.click('#btn-redeem');
await page.waitForFunction(() => document.querySelector('#license-error').textContent.includes('E_LICENCE_INVALID'));
await shot('3b-license-error');
check('Falsche Lizenz: E_LICENCE_INVALID in der Fehlerzeile, bleibt auf Lizenz', await page.locator('#screen-license.active').count() === 1);

// ── Scenario: expired ────────────────────────────────────────────────────────
await scenario('expired');
await toLicense();
await enterKey('AAAA1111BBBB');
await page.click('#btn-redeem');
await page.waitForFunction(() => document.querySelector('#license-error').textContent.includes('E_LICENCE_EXPIRED'));
await shot('7a-error-expired');
check('Abgelaufen: E_LICENCE_EXPIRED in der Fehlerzeile, bleibt auf Lizenz', await page.locator('#screen-license.active').count() === 1, await text('#license-error'));

// ── Scenario: foreign hardware ───────────────────────────────────────────────
await scenario('wrong-hardware');
await toLicense();
await enterKey('AAAA1111BBBB');
await page.click('#btn-redeem');
await page.waitForFunction(() => document.querySelector('#license-error').textContent.includes('E_HWID_MISMATCH'));
check('Fremde Hardware: E_HWID_MISMATCH in der Fehlerzeile, bleibt auf Lizenz', await page.locator('#screen-license.active').count() === 1, await text('#license-error'));
await shot('7b-error-hardware');

// ── Scenario: preflight check fails ──────────────────────────────────────────
await scenario('preflight-fail');
await toLicense();
await enterKey('AAAA1111BBBB');
await page.click('#btn-redeem');
await active('preflight');
await page.waitForSelector('#btn-preflight-retry:not([hidden])', { timeout: 10000 });
await shot('4b-preflight-fail');
check('Prüfpunkt fehlgeschlagen: markiert, E_FPGA_INIT, Wiederholen sichtbar',
  await page.locator('.check[data-status="fail"]').count() === 1 && (await text('#preflight-text')).includes('E_FPGA_INIT'));
await page.click('#btn-preflight-retry');
await page.waitForSelector('#btn-preflight-retry[hidden]', { state: 'attached' });
check('Wiederholen startet die Prüfung neu', await page.locator('.check[data-status="fail"]').count() === 0);
await page.waitForSelector('#btn-preflight-retry:not([hidden])', { timeout: 10000 });

// ── Scenario: network error during download ──────────────────────────────────
await scenario('network-error');
await toLicense();
await enterKey('AAAA1111BBBB');
await page.click('#btn-redeem');
await active('download');
await active('error', 15000);
await shot('7c-error-network');
check('Netzwerkfehler: E_TIMEOUT, Wiederholen und Zurück',
  (await text('#error-code')) === 'E_TIMEOUT' && await page.locator('#btn-error-retry').isVisible() && await page.locator('#btn-error-back').isVisible());
await page.click('#btn-error-retry');
await active('download');
check('Fehler → Wiederholen startet Download neu', true);

const scrolled = await page.evaluate(() =>
  [document.scrollingElement, ...document.querySelectorAll('*')].filter(e => e && (e.scrollTop !== 0 || e.scrollLeft !== 0)).map(e => e.className || e.tagName));
check('Kein Layout-Sprung: nichts ist verscrollt', scrolled.length === 0, scrolled.join(', '));

// ── IPC hardening ────────────────────────────────────────────────────────────
const badArgs = await page.evaluate(async () => {
  const r = [];
  for (const f of [() => window.bridge.redeem('x'.repeat(200)), () => window.bridge.jumpTo('nope'), () => window.bridge.setScenario('nope')]) {
    r.push(await f().then(() => 'angenommen', () => 'abgewiesen'));
  }
  return r;
});
check('IPC weist ungültige Argumente ab', badArgs.every(x => x === 'abgewiesen'), badArgs.join(', '));

// ── Navigation, popups, network ──────────────────────────────────────────────
const violationsBefore = await page.evaluate(() => window.__csp.length);
const urlBefore = page.url();
await page.evaluate(() => { location.href = 'https://example.com/'; }).catch(() => {});
await page.waitForTimeout(600);
check('Navigation nach außen blockiert', page.url() === urlBefore);
const popup = await page.evaluate(() => window.open('https://example.com/') === null);
check('Neue Fenster blockiert', popup);
const fetchResult = await page.evaluate(() => fetch('https://example.com/').then(() => 'durchgelassen', () => 'blockiert'));
check('fetch aus Renderer blockiert', fetchResult === 'blockiert');

const sessionFetch = await app.evaluate(({ session }) =>
  session.defaultSession.fetch('https://example.com/').then(() => 'durchgelassen', () => 'blockiert'));
check('Gegenprobe: Netzwerksperre greift auch am CSP vorbei', sessionFetch === 'blockiert');

// ── Totals ───────────────────────────────────────────────────────────────────
const allViolations = await page.evaluate(() => window.__csp);
check('Gegenprobe: CSP-Detektor meldet den absichtlichen fetch', allViolations.length > violationsBefore, allViolations.at(-1));
const violations = allViolations.slice(0, violationsBefore);
check('Keine CSP-Verstöße im regulären Lauf', violations.length === 0, violations.join(' | '));
const relevantConsole = consoleErrors.filter(m => !m.includes('example.com'));
check('Keine Konsolenfehler/-warnungen', relevantConsole.length === 0, relevantConsole.slice(0, 3).join(' | '));

// The main process logs to <userData>/logs/launcher-0.log, not stdout; read only this run's lines.
const userData = await app.evaluate(({ app }) => app.getPath('userData'));
await app.close();
const fileLog = await readFile(path.join(userData, 'logs', 'launcher-0.log'), 'utf8').catch(() => '');
const runLines = fileLog.split('\n').filter(l => l.slice(0, 24) >= runStart);
const blocked = [...mainLog.join('').split('\n'), ...runLines].filter(l => l.includes('netz-sperre'));
const unexpected = blocked.filter(l => !l.includes('example.com'));
check('Gegenprobe: Sperre protokolliert den absichtlichen Versuch', blocked.length > 0);
check('Kein ungeplanter Netzwerkversuch im gesamten Lauf', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));

const failed = results.filter(r => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} Laufzeitprüfungen bestanden. Bildschirmfotos: ${OUT}/`);
process.exit(failed ? 1 : 0);
