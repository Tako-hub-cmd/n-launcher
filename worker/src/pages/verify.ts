// HTML of the verification pages (GET/POST /verify), Nexus style: the animated N logo GIF
// (worker/public/verify/nexus.gif, served as a static asset) next to a plain black panel, red only
// as an accent, condensed display type and monospace labels.
// Template functions only; every dynamic value goes through esc(). The inline <style> and <script>
// carry the per-response CSP nonce, so the page needs no 'unsafe-inline'. Inline style attributes are
// not used anywhere (the CSP would block them).

export const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
export const LOGO_GIF = '/verify/nexus.gif';
export const LOGO_STILL = '/verify/still.png';
export const TOUCH_ICON = '/verify/icon-180.png';

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function esc(value: string): string {
  return String(value).replace(/[&<>"']/g, c => ESCAPES[c] ?? c);
}

// Film grain as an inline SVG (allowed by img-src data:).
const GRAIN = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 .55 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E";

const DISPLAY = '"Bahnschrift SemiBold SemiConden","Bahnschrift","Arial Narrow","Roboto Condensed","Helvetica Neue",Impact,sans-serif';
const MONO = 'ui-monospace,"Cascadia Mono","SF Mono",Consolas,"Liberation Mono",monospace';

const CSS = `
*{box-sizing:border-box;margin:0;padding:0}
html{background:#08080A}
body{min-height:100vh;display:grid;grid-template-columns:minmax(0,1.25fr) minmax(380px,1fr);background:#08080A;color:#EDEDED;
  font:15px/1.6 "Segoe UI",Inter,system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}

/* ---- left: the animated N ---- */
.media{position:relative;overflow:hidden;min-height:100vh;background:#05050B}
.ambient{position:absolute;inset:-25%;z-index:0}
.ambient picture{display:block;width:100%;height:100%}.ambient img{width:100%;height:100%;object-fit:cover;filter:blur(80px) saturate(1.3) brightness(.45)}
.tile{position:absolute;z-index:2;left:50%;top:41%;width:min(300px,46%);aspect-ratio:1;transform:translate(-50%,-50%);
  border-radius:30px;overflow:hidden;background:#000;
  box-shadow:0 0 0 1px rgba(255,255,255,.10),0 50px 100px -40px #000,0 0 140px -30px rgba(232,32,47,.55);
  -webkit-box-reflect:below 16px linear-gradient(transparent 72%,rgba(255,255,255,.16))}
.tile img{display:block;width:100%;height:100%}
.tile::after{content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.18),inset 0 0 0 1px rgba(255,255,255,.04);
  background:linear-gradient(155deg,rgba(255,255,255,.10),rgba(255,255,255,0) 38%)}
.media::before{content:"";position:absolute;inset:0;z-index:1;background:url("${GRAIN}");opacity:.10;mix-blend-mode:overlay;pointer-events:none}
.media::after{content:"";position:absolute;inset:0;z-index:1;pointer-events:none;
  background:linear-gradient(90deg,rgba(8,8,10,0) 70%,#08080A 100%),linear-gradient(0deg,rgba(8,8,10,.9) 0%,rgba(8,8,10,0) 32%)}
.mark{position:absolute;z-index:3;top:34px;left:40px;font:700 13px/1 ${MONO};letter-spacing:.32em;color:#EDEDED;text-transform:uppercase}
.mark::before{content:"";display:inline-block;width:8px;height:8px;margin-right:12px;background:#E8202F;vertical-align:1px}
.kicker{position:absolute;z-index:3;left:40px;bottom:44px;right:40px;
  font-family:${DISPLAY};font-weight:700;font-stretch:condensed;text-transform:uppercase;
  font-size:clamp(56px,7vw,112px);line-height:.86;letter-spacing:-.01em;color:#fff}
.kicker b{color:#E8202F;font-weight:inherit}
.tag{position:absolute;z-index:3;right:24px;bottom:24px;font:11px/1 ${MONO};letter-spacing:.14em;color:rgba(237,237,237,.4);text-transform:uppercase}

/* ---- right: the panel ---- */
.panel{display:flex;flex-direction:column;justify-content:space-between;padding:56px 56px 32px;min-height:100vh;
  border-left:1px solid rgba(255,255,255,.06)}
.body{max-width:400px;width:100%;margin:auto 0;animation:in .5s ease-out both}
.label{display:flex;gap:10px;align-items:center;font:12px/1.4 ${MONO};letter-spacing:.12em;text-transform:uppercase;color:#8A8A92}
.label::before{content:"";flex:none;width:22px;height:2px;background:#E8202F}
h1{margin:22px 0 12px;font-family:${DISPLAY};font-weight:700;font-stretch:condensed;font-size:40px;line-height:1;
  letter-spacing:-.005em;text-transform:uppercase;color:#fff}
p{color:#9C9CA4;max-width:36ch}
.chan{color:#fff;font-family:${MONO};font-size:.92em;border-bottom:1px solid #E8202F}
.alert{margin-top:22px;padding:12px 14px;border-left:3px solid #E8202F;background:rgba(232,32,47,.08);color:#F3C6CA;font-size:14px;line-height:1.5}
.widget{margin:28px 0 14px;min-height:65px}
.widget .cf-turnstile{width:100%}
.actions{margin-top:30px}
.btn{display:flex;width:100%;align-items:center;justify-content:space-between;gap:12px;padding:16px 18px;border:0;border-radius:2px;
  background:#E8202F;color:#fff;font:700 15px/1 ${DISPLAY};font-stretch:condensed;letter-spacing:.08em;text-transform:uppercase;
  text-decoration:none;cursor:pointer;transition:background .15s,color .15s}
.btn::after{content:"\\2192";font-family:${MONO};font-size:17px;transition:transform .15s}
.btn:hover{background:#fff;color:#08080A}
.btn:hover::after{transform:translateX(4px)}
.btn:focus-visible{outline:2px solid #fff;outline-offset:3px}
.btn:disabled{background:#2A2A30;color:#6E6E76;cursor:not-allowed}
.btn:disabled::after{transform:none}
.hint{margin-top:14px;font-size:13px;color:#66666E}
.count{height:2px;margin-top:24px;background:rgba(255,255,255,.08)}
.count i{display:block;height:100%;background:#E8202F;transform-origin:left;animation:count 2s linear forwards}
footer{display:flex;justify-content:space-between;gap:16px;padding-top:24px;margin-top:40px;border-top:1px solid rgba(255,255,255,.06);
  font:11px/1.4 ${MONO};letter-spacing:.12em;text-transform:uppercase;color:#55555C}

@keyframes in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes count{from{transform:scaleX(1)}to{transform:scaleX(0)}}

@media (max-width:860px){
  body{display:block}
  .media{min-height:0;display:flex;flex-direction:column;align-items:flex-start;
    padding:calc(70px + env(safe-area-inset-top)) 22px 28px}
  .media::after{background:linear-gradient(0deg,#08080A 0%,rgba(8,8,10,.55) 35%,rgba(8,8,10,0) 70%)}
  .ambient{inset:-40% -60% 0 -60%}
  .mark{top:calc(24px + env(safe-area-inset-top));left:22px;font-size:12px}
  .tile{position:relative;left:auto;top:auto;transform:none;width:112px;border-radius:26px;margin-bottom:28px;
    -webkit-box-reflect:unset;box-shadow:0 0 0 1px rgba(255,255,255,.10),0 26px 50px -22px #000,0 0 80px -12px rgba(232,32,47,.65)}
  .kicker{position:relative;left:auto;right:auto;bottom:auto;font-size:clamp(56px,18vw,80px)}
  .tag{display:none}
  .panel{min-height:0;padding:6px 22px calc(22px + env(safe-area-inset-bottom));border-left:0}
  .body{margin:0;max-width:none}
  .label{font-size:11px;letter-spacing:.08em}
  h1{font-size:30px;margin:18px 0 10px}
  p{max-width:none}
  .widget{margin:22px 0 10px}
  .actions{margin-top:24px}
  .btn{padding:19px 18px;font-size:16px}
  .hint{font-size:12.5px}
  footer{margin-top:34px;padding-top:18px;font-size:10px;letter-spacing:.1em}
}
@media (max-width:360px){.kicker{font-size:52px}h1{font-size:27px}.label{letter-spacing:.04em}}
@media (prefers-reduced-motion:reduce){.body{animation:none}.count i{animation:none}}
`;

const RULES = '<span class="chan">#rules</span>';

interface Layout {
  nonce: string;
  title: string;
  kicker: string; // big text on the photo, one word per line; a trailing "." is drawn red
  main: string;
  head?: string;
}

function layout({ nonce, title, kicker, main, head = '' }: Layout): string {
  const k = esc(kicker).replace(/\.$/, '<b>.</b>').replace(/ /g, '<br>');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#08080A">
<title>${esc(title)} · Nexus</title>
<link rel="icon" type="image/gif" href="${LOGO_GIF}">
<link rel="apple-touch-icon" href="${TOUCH_ICON}">
<style nonce="${esc(nonce)}">${CSS}</style>
${head}
</head>
<body>
<aside class="media" aria-hidden="true">
<div class="ambient"><picture><source srcset="${LOGO_STILL}" media="(prefers-reduced-motion: reduce)"><img src="${LOGO_GIF}" alt=""></picture></div>
<div class="tile"><picture><source srcset="${LOGO_STILL}" media="(prefers-reduced-motion: reduce)"><img src="${LOGO_GIF}" alt=""></picture></div>
<div class="mark">Nexus</div>
<div class="kicker">${k}</div>
<span class="tag">nexus-ware.com/verify</span>
</aside>
<main class="panel">
<div class="body">
${main}
</div>
<footer><span>Nexus · Verification</span><span>nexus-ware.com</span></footer>
</main>
</body>
</html>
`;
}

const linkButton = (href: string, label: string) =>
  `<div class="actions"><a class="btn" href="${esc(href)}" rel="noreferrer">${esc(label)}</a></div>`;

// ---- pages -----------------------------------------------------------------------------------

// The captcha page. `error`: shown above the widget after a failed attempt (same token, still valid).
export function formPage(o: { nonce: string; token: string; siteKey: string; error?: string }): string {
  const nonce = esc(o.nonce);
  const head = `<script nonce="${nonce}">
function nxReady(){var b=document.getElementById('go');if(b)b.disabled=false}
function nxReset(){var b=document.getElementById('go');if(b)b.disabled=true}
document.addEventListener('DOMContentLoaded',function(){
  var f=document.getElementById('f');
  if(f)f.addEventListener('submit',function(){var b=document.getElementById('go');b.disabled=true;b.textContent='Verifying\\u2026'});
});
</script>
<script nonce="${nonce}" src="${TURNSTILE_SCRIPT}" async defer></script>`;
  const alert = o.error ? `<div class="alert" role="alert">${esc(o.error)}</div>` : '';
  const main = `<div class="label">Step 2 of 2 · Prove you're human</div>
<h1>One last check</h1>
<p>Rules accepted. Pass the check below and every channel on the Nexus server opens up.</p>
${alert}
<form id="f" method="post" action="/verify">
<input type="hidden" name="t" value="${esc(o.token)}">
<div class="widget"><div class="cf-turnstile" data-sitekey="${esc(o.siteKey)}" data-theme="dark" data-language="en" data-size="flexible" data-action="verify" data-callback="nxReady" data-expired-callback="nxReset" data-error-callback="nxReset"></div></div>
<button class="btn" id="go" type="submit" disabled>Verify &amp; enter Nexus</button>
</form>
<noscript><p class="hint">Please turn on JavaScript to complete the check.</p></noscript>
<p class="hint">This link works once and expires 10 minutes after you pressed the button.</p>`;
  return layout({ nonce: o.nonce, title: 'Verify', kicker: 'Almost in.', main, head });
}

export function expiredPage(o: { nonce: string; discordUrl: string }): string {
  const main = `<div class="label">Link expired</div>
<h1>This link has expired</h1>
<p>Verification links work once and only for 10 minutes. Head back to Discord and press the button in ${RULES} again to get a fresh one.</p>
${linkButton(o.discordUrl, 'Back to Discord')}`;
  return layout({ nonce: o.nonce, title: 'Link expired', kicker: 'Too late.', main });
}

// Redirects to Discord after 2 seconds; the bar shows the countdown and the button is there for
// browsers that block the refresh.
export function successPage(o: { nonce: string; discordUrl: string }): string {
  const head = `<meta http-equiv="refresh" content="2;url=${esc(o.discordUrl)}">`;
  const main = `<div class="label">Verified</div>
<h1>You're verified</h1>
<p>Welcome to Nexus. Every channel is unlocked now. Taking you back to Discord…</p>
<div class="count" aria-hidden="true"><i></i></div>
${linkButton(o.discordUrl, 'Back to Discord')}`;
  return layout({ nonce: o.nonce, title: "You're verified", kicker: "You're in.", main, head });
}

export function notMemberPage(o: { nonce: string; joinUrl: string }): string {
  const main = `<div class="label">Not on the server</div>
<h1>Join the server first</h1>
<p>We couldn't find you on the Nexus server. Join it, then press the button in ${RULES} again.</p>
${linkButton(o.joinUrl, 'Join the server')}`;
  return layout({ nonce: o.nonce, title: 'Join the server first', kicker: 'Not yet.', main });
}

// Any other outcome: a title, one sentence and an optional way back to Discord.
export function messagePage(o: { nonce: string; title: string; text: string; discordUrl?: string }): string {
  const main = `<div class="label">Hold up</div>
<h1>${esc(o.title)}</h1>
<p>${esc(o.text)}</p>
${o.discordUrl ? linkButton(o.discordUrl, 'Back to Discord') : ''}`;
  return layout({ nonce: o.nonce, title: o.title, kicker: 'Hold up.', main });
}
