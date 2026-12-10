import type { AppState, CheckId, CheckStatus, ScreenName } from '../types';
import { CHECK_DEFS, SCENARIOS, SCENARIO_LABELS, SCREENS } from '../types';
import { startStarfield } from './starfield';

const bridge = window.bridge;

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} fehlt`);
  return el as T;
}

// ── Icons (built with DOM APIs, no inline markup or styles) ──────────────────

const SVG_NS = 'http://www.w3.org/2000/svg';

function icon(d: string, width = 1.6): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', String(width));
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

const CHECK_ICONS: Record<CheckId, string> = {
  platform: 'M3 5h18v11H3z M8 20h8 M12 16v4',
  dll: 'M4 7l8-4 8 4v10l-8 4-8-4z M12 3v18 M4 7l8 4 8-4',
  ftdi: 'M9 3H5a2 2 0 0 0-2 2v4m6-6h10a2 2 0 0 1 2 2v4M9 3v18m0 0h10a2 2 0 0 0 2-2V9M9 21H5a2 2 0 0 1-2-2V9m0 0h18',
  leechcore: 'M6 6h12v12H6z M9 2v4 M15 2v4 M9 18v4 M15 18v4 M2 9h4 M2 15h4 M18 9h4 M18 15h4',
  fpga: 'M2 7h20v10H2z M6 17v3 M18 17v3 M10 10h7v4h-7z',
  firmware: 'M4 4h16v16H4z M4 9h16 M4 14h16 M9 9v10 M14 9v10',
};

const MARKS: Record<CheckStatus, string | null> = {
  pending: 'M12 12h.01',
  running: null,
  pass: 'M5 12.5l4.5 4.5L19 7',
  fail: 'M6 6l12 12M18 6L6 18',
  skipped: 'M7 12h10',
};

const STATUS_WORDS: Record<CheckStatus, string> = {
  pending: 'wartet',
  running: 'wird geprüft',
  pass: 'bestanden',
  fail: 'fehlgeschlagen',
  skipped: 'nicht geprüft',
};

// ── Formatting ───────────────────────────────────────────────────────────────

const num1 = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const dateFmt = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'long', year: 'numeric' });

function bytes(n: number): string {
  if (n >= 1e9) return `${num1.format(n / 1e9)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.round(n / 1e3)} KB`;
}

/**
 * Remaining runtime on the ready screen. With the exact end (from the title bar's source) it
 * matches the badge: under two days in hours with the time of day, otherwise in days.
 * Without it, falls back to the rounded day count.
 */
function expiryText(days: number | null, endsAt?: number | null, nowS = Math.floor(Date.now() / 1000)): string {
  if (days === null || endsAt === null) return 'Lizenz: unbegrenzt.';
  if (typeof endsAt === 'number') {
    const left = endsAt - nowS;
    if (left <= 0) return '';
    const until = new Date(endsAt * 1000);
    if (left <= 2 * 86_400) {
      const hours = Math.max(1, Math.ceil(left / 3600));
      return `Lizenz läuft noch ${hours} ${hours === 1 ? 'Stunde' : 'Stunden'}, bis ${dateTimeFmt.format(until)} Uhr.`;
    }
    const d = Math.ceil(left / 86_400);
    return `Lizenz läuft noch ${d} Tage, bis ${dateFmt.format(until)}.`;
  }
  if (days <= 0) return '';
  const until = new Date(Date.now() + days * 86_400_000);
  return `Lizenz läuft noch ${days} ${days === 1 ? 'Tag' : 'Tage'}, bis ${dateFmt.format(until)}.`;
}

// ── Account (title bar) ───────────────────────────────────────────────────────

const dateTimeFmt = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Remaining runtime as a short label plus how loudly to show it. */
function licenceLabel(endsAt: number | null, nowS = Math.floor(Date.now() / 1000)): { text: string; level: string } {
  if (endsAt === null) return { text: 'Lifetime', level: 'lifetime' };
  const left = endsAt - nowS;
  if (left <= 0) return { text: 'Abgelaufen', level: 'urgent' };
  if (left <= 3600) return { text: `< 1 Std.`, level: 'urgent' };
  if (left <= 86_400) return { text: `${Math.ceil(left / 3600)} Std.`, level: 'warn' };
  if (left <= 2 * 86_400) return { text: `${Math.ceil(left / 3600)} Std.`, level: 'ok' };
  const days = Math.ceil(left / 86_400);
  return { text: `${days} Tage`, level: 'ok' };
}

let shownAvatar: string | null | undefined;

function renderAccount(s: AppState): void {
  const box = $('account');
  const a = s.account;
  box.hidden = !a;
  if (!a) { shownAvatar = undefined; return; }

  $('account-name').textContent = a.name;
  box.title = `Angemeldet als ${a.name}`;
  // Rebuild the picture only when it changed, so it does not flicker on every state update.
  if (shownAvatar !== a.avatar || !$('account-avatar').firstChild) {
    shownAvatar = a.avatar;
    const holder = $('account-avatar');
    if (a.avatar?.startsWith('data:image/png;base64,')) {
      const img = document.createElement('img');
      img.alt = '';
      img.src = a.avatar;
      img.addEventListener('error', () => { holder.replaceChildren(initial(a.name)); }, { once: true });
      holder.replaceChildren(img);
    } else {
      holder.replaceChildren(initial(a.name));
    }
  }

  const pill = $('licence-pill');
  if (a.licenceEndsAt === undefined) {
    pill.hidden = true;
    return;
  }
  const { text, level } = licenceLabel(a.licenceEndsAt);
  pill.hidden = false;
  pill.dataset.level = level;
  pill.textContent = `Lizenz · ${text}`;
  pill.title = a.licenceEndsAt === null
    ? 'Lizenz ohne Ablaufdatum'
    : `Lizenz läuft bis ${dateTimeFmt.format(new Date(a.licenceEndsAt * 1000))}`;
}

function initial(name: string): Text {
  return document.createTextNode(([...name.trim()][0] ?? '?').toUpperCase());
}

// ── Step rail ─────────────────────────────────────────────────────────────────

const STEP_OF: Partial<Record<ScreenName, number>> = {
  login: 0, guild: 1, license: 2, preflight: 3, download: 4, ready: 4, waiting: 4,
};
let lastStep = 0;

function renderSteps(s: AppState): void {
  // The error screen keeps the step it interrupted; splash shows the rail empty.
  const step = s.screen === 'error' ? lastStep : STEP_OF[s.screen];
  if (step !== undefined) lastStep = step;
  const rail = $('rail');
  rail.toggleAttribute('data-hidden', s.screen === 'splash');
  for (const li of $('steps').querySelectorAll<HTMLLIElement>('.step')) {
    const i = Number(li.dataset.step);
    const state = step === undefined || i > step ? 'todo' : i < step ? 'done' : 'current';
    if (li.dataset.state !== state) {
      li.dataset.state = state;
      const dot = li.querySelector('.step-dot');
      dot?.replaceChildren(...(state === 'done' ? [icon('M5 12.5l4.5 4.5L19 7', 3.2)] : []));
    }
    li.toggleAttribute('data-failed', state === 'current' && s.screen === 'error');
    if (state === 'current') li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
  }
}

// ── Preflight list (built once, updated in place) ────────────────────────────

const checkRows = new Map<CheckId, { row: HTMLLIElement; detail: HTMLSpanElement; mark: HTMLSpanElement; status: CheckStatus | null }>();

function buildChecks(): void {
  const list = $('checks');
  for (const { id, label } of CHECK_DEFS) {
    const row = document.createElement('li');
    row.className = 'check';
    const ico = document.createElement('span');
    ico.className = 'check-icon';
    ico.append(icon(CHECK_ICONS[id]));
    const text = document.createElement('span');
    text.className = 'check-text';
    const l = document.createElement('span');
    l.className = 'check-label';
    l.textContent = label;
    const detail = document.createElement('span');
    detail.className = 'check-detail';
    text.append(l, detail);
    const mark = document.createElement('span');
    mark.className = 'check-mark';
    row.append(ico, text, mark);
    list.append(row);
    checkRows.set(id, { row, detail, mark, status: null });
  }
}

function renderChecks(state: AppState): void {
  for (const c of state.preflight.checks) {
    const r = checkRows.get(c.id);
    if (!r) continue;
    r.detail.textContent = c.detail;
    if (r.status === c.status) continue;
    r.status = c.status;
    r.row.dataset.status = c.status;
    r.row.setAttribute('aria-label', `${c.label}: ${STATUS_WORDS[c.status]}. ${c.detail}`);
    const d = MARKS[c.status];
    r.mark.replaceChildren(...(d ? [icon(d, c.status === 'pending' ? 4 : 2)] : []));
  }
}

// ── Render ───────────────────────────────────────────────────────────────────

// Delay spinner text by 300ms so sub-300ms responses never flash a "loading…" label.
// s.busy disables buttons immediately (prevents double-clicks); visibleBusy drives labels.
let currentState: AppState | null = null;
let visibleBusy = false;
let busyTimer: ReturnType<typeof setTimeout> | null = null;

function updateVisibleBusy(busy: boolean): void {
  if (busy && !visibleBusy) {
    if (!busyTimer) {
      busyTimer = setTimeout(() => {
        busyTimer = null;
        visibleBusy = true;
        if (currentState) render(currentState);
      }, 300);
    }
  } else if (!busy) {
    if (busyTimer !== null) {
      clearTimeout(busyTimer);
      busyTimer = null;
    }
    visibleBusy = false;
  }
}

let lastScreen: ScreenName | null = null;

function setBar(id: string, fraction: number): void {
  $(id).style.transform = `scaleX(${Math.max(0, Math.min(1, fraction))})`;
}

function render(s: AppState): void {
  currentState = s;
  updateVisibleBusy(s.busy);
  for (const name of SCREENS) {
    const el = $(`screen-${name}`);
    const active = name === s.screen;
    el.classList.toggle('active', active);
    el.inert = !active;
  }

  // Splash
  setBar('splash-bar', s.splash.progress / 100);
  $('splash-text').textContent = s.splash.text;

  // Login
  $('login-text').textContent = s.login.text;
  $<HTMLButtonElement>('btn-login').disabled = s.busy;
  $('btn-login-label').textContent = visibleBusy && s.screen === 'login' ? 'Anmeldung läuft…' : 'Mit Discord anmelden';

  // Guild
  $('guild-text').textContent = s.guild.text;
  const pollsEl = $('guild-polls');
  if (s.screen === 'guild' && s.guild.pollsLeft > 0) {
    const secsLeft = s.guild.pollsLeft * 5;
    const mins = Math.floor(secsLeft / 60);
    const secs = secsLeft % 60;
    pollsEl.textContent = `Automatische Prüfung läuft noch ${mins}:${String(secs).padStart(2, '0')} min.`;
    pollsEl.hidden = false;
  } else {
    pollsEl.hidden = true;
  }
  $<HTMLButtonElement>('btn-join-guild').hidden = s.screen !== 'guild' || !s.guild.inviteUrl;

  // License
  const input = $<HTMLInputElement>('license-input');
  $('license-text').textContent = s.license.text;
  $('license-error').textContent = s.license.error;
  input.disabled = s.busy;
  input.setAttribute('aria-invalid', String(s.license.error !== ''));
  $<HTMLButtonElement>('btn-redeem').disabled = s.busy;
  $('btn-redeem-label').textContent = visibleBusy && s.screen === 'license' ? 'Wird geprüft…' : 'Einlösen';
  $<HTMLButtonElement>('btn-request-licence').disabled = s.busy;

  // Preflight
  $('preflight-text').textContent = s.preflight.text;
  renderChecks(s);
  const retry = $<HTMLButtonElement>('btn-preflight-retry');
  retry.hidden = !s.preflight.failed;
  retry.disabled = s.busy;

  // Download
  const d = s.download;
  const fraction = d.totalBytes > 0 ? d.receivedBytes / d.totalBytes : 0;
  $('download-text').textContent = d.text;
  $('download-pct').textContent = `${Math.floor(fraction * 100)} %`;
  setBar('download-bar', fraction);
  $('download-size').textContent = d.totalBytes > 0 ? `${bytes(d.receivedBytes)} von ${bytes(d.totalBytes)}` : '—';
  $('download-speed').textContent = d.bytesPerSecond > 0 ? `${bytes(d.bytesPerSecond)}/s` : '—';
  const sum = $('download-checksum');
  sum.dataset.state = d.checksum;
  sum.textContent =
    d.checksum === 'valid' ? d.checksumValue
    : d.checksum === 'verifying' ? 'Wird verifiziert…'
    : d.checksum === 'invalid' ? 'Stimmt nicht überein'
    : 'Ausstehend';
  sum.title = d.checksumValue;

  // Waiting
  $('waiting-text').textContent = s.waiting.text;
  $<HTMLButtonElement>('btn-cancel-wait').hidden = !s.busy;

  // Ready
  $('ready-text').textContent = s.ready.text;
  $('ready-expiry').textContent = expiryText(s.ready.expiresInDays, s.account?.licenceEndsAt);
  $<HTMLButtonElement>('btn-launch').disabled = s.busy;
  $('btn-launch-label').textContent = visibleBusy && s.screen === 'ready' ? 'Wird gestartet…' : 'Starten';

  renderAccount(s);
  renderSteps(s);

  // Error
  if (s.error) {
    $('error-code').textContent = s.error.code;
    $('error-message').textContent = s.error.message;
    $('btn-error-retry').hidden = !s.error.canRetry;
    $('btn-error-back').hidden = !s.error.canGoBack;
  }

  // Developer menu
  $('dev-toggle').hidden = !s.dev.enabled;
  for (const b of $('dev-scenarios').querySelectorAll<HTMLButtonElement>('button')) {
    b.setAttribute('aria-pressed', String(b.dataset.scenario === s.dev.scenario));
  }

  if (s.screen !== lastScreen) {
    lastScreen = s.screen;
    if (s.screen === 'license') {
      input.value = '';
      setTimeout(() => input.focus({ preventScroll: true }), 160);
    }
  }
}

// ── Developer menu ───────────────────────────────────────────────────────────

const SCREEN_LABELS: Record<ScreenName, string> = {
  splash: 'Splash',
  login: 'Anmeldung',
  guild: 'Discord-Server',
  license: 'Lizenz',
  preflight: 'Vorprüfung',
  download: 'Download',
  waiting: 'Warten',
  ready: 'Bereit',
  error: 'Fehler',
};

function buildDevMenu(): void {
  const backdrop = $('dev-backdrop');
  const close = () => { backdrop.hidden = true; };
  const toggle = () => {
    if ($('dev-toggle').hidden) return;
    backdrop.hidden = !backdrop.hidden;
  };

  for (const s of SCENARIOS) {
    const b = document.createElement('button');
    b.dataset.scenario = s;
    b.textContent = SCENARIO_LABELS[s];
    b.addEventListener('click', () => { close(); void bridge.setScenario(s); });
    $('dev-scenarios').append(b);
  }
  for (const s of SCREENS) {
    const b = document.createElement('button');
    b.textContent = SCREEN_LABELS[s];
    b.addEventListener('click', () => { close(); void bridge.jumpTo(s); });
    $('dev-screens').append(b);
  }

  $('dev-toggle').addEventListener('click', toggle);
  backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });
  document.addEventListener('keydown', e => {
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'd') { e.preventDefault(); toggle(); }
    if (e.key === 'Escape') close();
  });
}

// ── Wiring ───────────────────────────────────────────────────────────────────

function wire(): void {
  $('btn-minimize').addEventListener('click', () => void bridge.minimize());
  $('btn-close').addEventListener('click', () => void bridge.close());
  $('btn-login').addEventListener('click', () => void bridge.login());
  $('btn-join-guild').addEventListener('click', () => void bridge.openInvite());
  $('btn-request-licence').addEventListener('click', () => void bridge.requestLicence());
  $('btn-preflight-retry').addEventListener('click', () => void bridge.retryPreflight());
  $('btn-launch').addEventListener('click', () => void bridge.launch());
  $('btn-cancel-wait').addEventListener('click', () => void bridge.cancelWait());
  $('btn-error-retry').addEventListener('click', () => void bridge.retryFromError());
  $('btn-error-back').addEventListener('click', () => void bridge.backFromError());

  const input = $<HTMLInputElement>('license-input');
  input.addEventListener('input', () => {
    const sel = input.selectionStart ?? input.value.length;
    const rawBefore = Math.min(input.value.slice(0, sel).replace(/[^A-Z0-9]/gi, '').length, 12);
    const raw = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    input.value = raw.match(/.{1,4}/g)?.join('-') ?? '';
    const dashes = Math.min(Math.floor(rawBefore / 4), 2);
    const newPos = Math.min(rawBefore + dashes, input.value.length);
    input.setSelectionRange(newPos, newPos);
    input.setAttribute('aria-invalid', 'false');
    $('license-error').textContent = '';
  });
  const submit = () => void bridge.redeem(input.value);
  $('btn-redeem').addEventListener('click', submit);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
}

async function main(): Promise<void> {
  startStarfield($<HTMLCanvasElement>('stars'));
  buildChecks();
  buildDevMenu();
  wire();
  bridge.onState(render);
  render(await bridge.getState());
  // The remaining runtime in the title bar counts down without a state change.
  setInterval(() => { if (currentState) renderAccount(currentState); }, 60_000);
}

void main();
