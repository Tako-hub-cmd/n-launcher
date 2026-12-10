// The page Discord's redirect lands on (loopback server in auth.ts). Fully static: nothing from
// the request is echoed into it, so the only input is which of three outcomes to show.
import { randomBytes } from 'node:crypto';

export type CallbackOutcome = 'ok' | 'denied' | 'invalid';

const ACCENT = '#E8202F';
const LINE = '#F2F2F4';
const MUTED = '#8A8A93';
const CLOSE_AFTER_MS = 2400;

// Nexus mark: same paths as discord/assets/src/style.mjs, on its 1024 grid.
const MARK_PATHS = [
  'M290 165L497 165L575.2 413.4L455 497L432 388L392.8 540.4L185 685Z',
  'M745 168L925 168L640 368Z',
  'M25 835L382.3 581.1L335 763L190 763Z',
  'M476.5 514.2L583.1 438.4L615 540L655.5 387L975 160C900 215 820 300 800 395L695 763L565 763Z',
];
const MARK_VIEWBOX = '20 155 960 685';
const markSvg = (attrs: string, fill: string): string =>
  `<svg ${attrs} viewBox="${MARK_VIEWBOX}" xmlns="http://www.w3.org/2000/svg">`
  + MARK_PATHS.map(d => `<path d="${d}" fill="${fill}"/>`).join('') + '</svg>';

const FAVICON = `data:image/svg+xml,${encodeURIComponent(markSvg('', ACCENT))}`;

// State glyphs from discord/assets/src/glyphs.mjs (24-unit grid, stroke 2).
const stroke = (c: string): string =>
  `fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"`;
const GLYPHS: Record<CallbackOutcome, string> = {
  ok: `<circle cx="12" cy="12" r="9" ${stroke(LINE)}/><path d="M8 12.5l2.8 2.8L16.3 9.2" ${stroke(LINE)}/>`,
  denied: `<circle cx="12" cy="12" r="9" ${stroke(ACCENT)}/><path d="M9 9l6 6M15 9l-6 6" ${stroke(ACCENT)}/>`,
  invalid: `<path d="M12 3.5L21.5 20H2.5Z" ${stroke(LINE)}/><path d="M12 9.5v4.5" ${stroke(ACCENT)}/>`
    + `<circle cx="12" cy="17" r="1.24" fill="${ACCENT}"/>`,
};

const COPY: Record<CallbackOutcome, { title: string; text: string }> = {
  ok: {
    title: 'Anmeldung bestätigt',
    text: 'Discord hat dich angemeldet. Der Launcher übernimmt ab hier.',
  },
  denied: {
    title: 'Anmeldung abgebrochen',
    text: 'Du hast die Anmeldung in Discord abgelehnt. Im Launcher kannst du es erneut versuchen.',
  },
  invalid: {
    title: 'Anmeldung unvollständig',
    text: 'Die Antwort von Discord war unvollständig. Starte die Anmeldung im Launcher neu.',
  },
};

/** Deterministic, so the page is byte-identical on every request. */
function starfield(count: number): string {
  let seed = 7;
  const rnd = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let out = '';
  for (let i = 0; i < count; i++) {
    const x = (rnd() * 1600).toFixed(1);
    const y = (rnd() * 1000).toFixed(1);
    const r = (0.4 + rnd() * 1.0).toFixed(2);
    const o = (0.15 + rnd() * 0.55).toFixed(2);
    out += `<circle cx="${x}" cy="${y}" r="${r}" fill="${LINE}" opacity="${o}"/>`;
  }
  return `<svg class="stars" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${out}</svg>`;
}
const STARS = starfield(150);

export function callbackOutcome(q: URLSearchParams): CallbackOutcome {
  if (q.get('error')) return 'denied';
  return q.get('code') && q.get('state') ? 'ok' : 'invalid';
}

export function newNonce(): string {
  return randomBytes(16).toString('base64');
}

export function callbackHeaders(nonce: string): Record<string, string> {
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    // The URL carries the one-time OAuth code: never leak it in a Referer.
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy':
      `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src data:; `
      + `base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  };
}

export function renderCallbackPage(outcome: CallbackOutcome, nonce: string): string {
  const { title, text } = COPY[outcome];
  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · N Launcher</title>
<link rel="icon" href="${FAVICON}">
<style nonce="${nonce}">
:root { --bg:#05060A; --accent:${ACCENT}; --text:${LINE}; --muted:${MUTED};
  --line:rgba(242,242,244,.08); --surface:rgba(242,242,244,.04); }
*,*::before,*::after { box-sizing:border-box; margin:0; padding:0; }
html,body { height:100%; }
body { background:var(--bg); color:var(--text); overflow:hidden;
  font:400 14px/1.55 'Segoe UI Variable Text','Segoe UI',system-ui,sans-serif;
  -webkit-font-smoothing:antialiased; display:grid; place-items:center; }
.stars { position:fixed; inset:0; width:100%; height:100%; pointer-events:none; }
.nebula { position:fixed; inset:0; pointer-events:none; filter:blur(8px);
  background:radial-gradient(ellipse 46% 38% at 78% 22%,rgba(232,32,47,.08),transparent 70%),
    radial-gradient(ellipse 40% 34% at 16% 86%,rgba(110,90,200,.06),transparent 70%); }
.card { position:relative; width:min(440px,calc(100vw - 32px)); padding:44px 40px 36px;
  text-align:center; background:rgba(10,11,16,.72); border:1px solid var(--line); border-radius:16px;
  box-shadow:0 0 0 1px rgba(255,255,255,.02),0 24px 60px rgba(0,0,0,.55);
  backdrop-filter:blur(6px); animation:rise .5s cubic-bezier(.2,0,0,1) both; }
.mark { display:block; height:64px; width:auto; margin:0 auto 28px;
  filter:drop-shadow(0 0 22px rgba(232,32,47,.45)); }
.brand { font-size:11px; font-weight:600; letter-spacing:.16em; text-transform:uppercase;
  color:var(--muted); margin-bottom:22px; }
.status { display:flex; align-items:center; justify-content:center; gap:10px; margin-bottom:10px; }
.status svg { width:26px; height:26px; flex:none; }
h1 { font:700 22px/1.25 'Segoe UI Variable Display','Segoe UI',system-ui,sans-serif; letter-spacing:-.01em; }
.text { color:var(--muted); max-width:330px; margin:0 auto; }
.bar { height:3px; margin:28px auto 14px; max-width:260px; border-radius:2px;
  background:var(--surface); overflow:hidden; }
.bar i { display:block; height:100%; width:100%; background:var(--accent); transform-origin:left;
  box-shadow:0 0 12px rgba(232,32,47,.6); animation:fill ${CLOSE_AFTER_MS}ms linear both; }
.hint { font-size:12px; color:var(--muted); min-height:18px; }
.hint b { color:var(--text); font-weight:600; }
@keyframes fill { from { transform:scaleX(0) } to { transform:scaleX(1) } }
@keyframes rise { from { opacity:0; transform:translateY(8px) } to { opacity:1; transform:none } }
@media (prefers-reduced-motion: reduce) { .card,.bar i { animation:none; } }
</style>
</head>
<body>
${STARS}
<div class="nebula" aria-hidden="true"></div>
<main class="card">
  ${markSvg('class="mark" role="img" aria-label="Nexus"', ACCENT)}
  <p class="brand">N Launcher · Anmeldung</p>
  <div class="status">
    <svg viewBox="0 0 24 24" aria-hidden="true">${GLYPHS[outcome]}</svg>
    <h1>${title}</h1>
  </div>
  <p class="text">${text}</p>
  <div class="bar" aria-hidden="true"><i></i></div>
  <p class="hint" id="hint" role="status">Zurück zum Launcher…</p>
</main>
<script nonce="${nonce}">
  // Drop the one-time code from the address bar and history.
  history.replaceState(null, '', location.pathname);
  setTimeout(function () {
    window.close();
    // Browsers only let a script close tabs it opened itself; if this one stays, say so.
    setTimeout(function () {
      document.getElementById('hint').innerHTML = 'Der Launcher ist wieder vorne. <b>Du kannst diesen Tab schließen.</b>';
    }, 250);
  }, ${CLOSE_AFTER_MS});
</script>
</body>
</html>`;
}
