// Static acceptance checks on the build output. Exit code 1 on any failure.
import { readFile } from 'node:fs/promises';

const read = p => readFile(p, 'utf8');
const { apiHost } = JSON.parse(await read('loader/api/network.json'));
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok, detail });

const html = await read('dist/renderer/index.html');
const css = await read('dist/renderer/styles.css');
const bundle = await read('dist/renderer/bundle.js');
const preload = await read('dist/main/preload.js');
const mainSrc = await read('src/main/main.ts');

// Renderer bundle: no Node access
const stripComments = s => s.replace(/\/\/# sourceMappingURL=.*$/m, '');
const b = stripComments(bundle);
check('Renderer: kein require()', !/\brequire\s*\(/.test(b));
check('Renderer: kein process', !/\bprocess\b/.test(b));
check('Renderer: kein module/exports', !/\bmodule\.exports\b|\bexports\./.test(b));
check('Renderer: kein eval/new Function', !/\beval\s*\(|new Function\s*\(/.test(b));

// CSP
const cspMatch = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
const csp = cspMatch?.[1] ?? '';
check('CSP vorhanden', csp.length > 0);
check('CSP ohne unsafe-*', !/unsafe-/.test(csp), csp);
check("CSP default-src 'none'", /default-src 'none'/.test(csp));
// connect-src must have EXACTLY one value: the configured host.
// A second host (e.g. injected https://evil.com) would fail here.
const connectSrcMatch = csp.match(/connect-src\s+([^;]+)/);
const connectSrcValues = connectSrcMatch ? connectSrcMatch[1].trim().split(/\s+/) : [];
check('CSP connect-src = genau der konfigurierte Host',
  connectSrcValues.length === 1 && connectSrcValues[0] === `https://${apiHost}`,
  csp);
// No directive OTHER than connect-src may carry an HTTPS/WSS URL.
const nonConnectDirectives = csp.split(';').filter(d => !d.trim().startsWith('connect-src'));
check('CSP andere Direktiven ohne Fremd-Hosts',
  !nonConnectDirectives.some(d => /https?:|wss?:|\*/.test(d)),
  csp);

// HTML/CSS: nothing that would need an exception
check('HTML: keine style-Attribute', !/\sstyle\s*=/.test(html));
check('HTML: keine Inline-Skripte', !/<script(?![^>]*\bsrc=)[^>]*>/.test(html));
check('HTML: keine Inline-Handler', !/\son[a-z]+\s*=/.test(html));
// Strip the CSP <meta> tag before checking for remote resources — the policy string
// legitimately contains https:// (the allowed API host) but loads nothing itself.
const htmlNoMeta = html.replace(/<meta[^>]+Content-Security-Policy[^>]*>/i, '');
check('HTML/CSS: keine Remote-Ressourcen',
  !/https?:\/\//.test(htmlNoMeta.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '')) &&
  !/https?:\/\//.test(css));
check('CSS: kein @import', !/@import/.test(css));

// Preload: only electron is required
const requires = [...preload.matchAll(/require\(["']([^"']+)["']\)/g)].map(m => m[1]);
check('Preload: lädt nur electron', requires.length > 0 && requires.every(r => r === 'electron'), requires.join(', '));
check('Preload: ipcRenderer nicht exponiert', !/exposeInMainWorld\([^)]*ipcRenderer\s*[,)]/.test(preload));

// Window hardening in source
for (const [flag, val] of [
  ['contextIsolation', 'true'],
  ['nodeIntegration', 'false'],
  ['sandbox', 'true'],
  ['webSecurity', 'true'],
  ['frame', 'false'],
  ['resizable', 'false'],
]) {
  check(`main.ts: ${flag}: ${val}`, new RegExp(`\\b${flag}:\\s*${val}\\b`).test(mainSrc));
}
check('main.ts: will-navigate blockiert', /will-navigate/.test(mainSrc));
check('main.ts: setWindowOpenHandler deny', /setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/.test(mainSrc));
check('main.ts: Netzwerksperre', /onBeforeRequest/.test(mainSrc));
check('main.ts: URL-Parsing (new URL statt startsWith)', /new URL\(url\)/.test(mainSrc));
check('main.ts: hostname-Prüfung', /\.hostname\s*===\s*apiHost/.test(mainSrc));

let failed = 0;
for (const r of results) {
  if (!r.ok) failed++;
  console.log(`${r.ok ? 'OK  ' : 'FAIL'}  ${r.name}${!r.ok && r.detail ? `  (${r.detail})` : ''}`);
}
console.log(`\n${results.length - failed}/${results.length} statische Prüfungen bestanden.`);
process.exit(failed ? 1 : 0);
