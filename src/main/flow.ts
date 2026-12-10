import type { AppState, CheckId, LauncherService, LicenceStatus, PreflightCheck, ScenarioName, ScreenName, ServiceError } from '../types';
import { daysLeft, emptyDownload, INLINE_LICENSE_ERRORS, LICENSE_PATTERN, pendingChecks, RETRYABLE_ERRORS } from '../types';
import { lookupError } from './errors';
import { isAllowedExternalUrl } from './external-url';
import { computeHwid } from './hardware';

type Listener = (state: AppState) => void;
export type DevSamples = Record<ScreenName, Partial<AppState>>;

// Hard timeout for all single-shot service calls (not download, which has AbortSignal).
const SERVICE_TIMEOUT_MS = 15_000;
const E_TIMEOUT: ServiceError = {
  code: 'E_TIMEOUT',
  message: 'Zeitüberschreitung. Prüfe deine Internetverbindung.',
};

function withTimeout<T>(p: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), SERVICE_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

// The preflight runs in well under a second; without a floor it only flickers past.
// The screen stays at least PREFLIGHT_MIN_MS in total and shows its result for PREFLIGHT_RESULT_MS.
export const PREFLIGHT_MIN_MS = 1500;
export const PREFLIGHT_RESULT_MS = 700;

/** Error log hook: main.ts passes the file logger; Flow itself stays free of Electron. */
export type FlowLog = (level: 'warn' | 'error', msg: string, fields?: Record<string, unknown>) => void;

/** A missing file on the server means "not available right now", not a broken answer. */
function downloadError(e: ServiceError): ServiceError {
  if (e.code === 'E_NOT_FOUND') {
    return { code: e.code, message: 'Der Download ist auf dem Server gerade nicht verfügbar. Versuche es später erneut.' };
  }
  return e;
}

const LICENCE_TEXT = {
  none: 'Gib deinen Lizenzschlüssel ein.',
  expired: 'Deine Lizenz ist abgelaufen. Löse einen neuen Schlüssel ein.',
};

function errorFor(code: string): ServiceError {
  return { code, message: lookupError(code).message };
}

/** Closing line of the preflight; says honestly when some checks were not run. */
export function preflightSummary(checks: readonly PreflightCheck[]): string {
  const skipped = checks.filter(c => c.status === 'skipped').length;
  if (skipped === 0) return 'Alle Prüfungen bestanden.';
  const passed = checks.filter(c => c.status === 'pass').length;
  return `${passed} ${passed === 1 ? 'Prüfung' : 'Prüfungen'} bestanden, ${skipped} nicht geprüft.`;
}

function initialState(devEnabled: boolean, scenario: ScenarioName): AppState {
  return {
    screen: 'splash',
    busy: false,
    account: null,
    splash: { progress: 0, text: 'Wird gestartet…' },
    login: { text: '' },
    guild: { text: '', inviteUrl: '', pollsLeft: 0 },
    license: { text: '', error: '' },
    preflight: { text: '', checks: pendingChecks(), failed: false },
    download: { ...emptyDownload(), text: '' },
    waiting: { text: '' },
    ready: { text: '', expiresInDays: 0 },
    error: null,
    dev: { enabled: devEnabled, scenario },
  };
}

/** Drives the screen sequence. Knows nothing about IPC or windows. */
export class Flow {
  private state: AppState;
  private listeners = new Set<Listener>();
  private generation = 0;
  private abort: AbortController | null = null;
  private guildPollTimer: ReturnType<typeof setTimeout> | null = null;
  private onErrorRetry: (() => void) | null = null;
  private onErrorBack: (() => void) | null = null;
  private hasRun = false;
  private lastFailedCheckId: CheckId | undefined = undefined;

  constructor(
    private readonly service: LauncherService,
    devEnabled: boolean,
    scenario: ScenarioName,
    private readonly samples: DevSamples | null = null,
    private readonly log: FlowLog = () => {},
  ) {
    this.state = initialState(devEnabled, scenario);
  }

  getState(): AppState {
    return structuredClone(this.state);
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(patch: Partial<AppState>): void {
    this.state = { ...this.state, ...patch };
    const snapshot = this.getState();
    for (const fn of this.listeners) fn(snapshot);
  }

  /** Cancels whatever async step is running; returns a token that stays valid until the next cancel. */
  private cancel(): number {
    this.abort?.abort();
    this.abort = null;
    if (this.guildPollTimer !== null) {
      clearTimeout(this.guildPollTimer);
      this.guildPollTimer = null;
    }
    return ++this.generation;
  }

  private alive(token: number): boolean {
    return token === this.generation;
  }

  async start(): Promise<void> {
    const t = this.cancel();
    this.set({ ...initialState(this.state.dev.enabled, this.state.dev.scenario) });
    try {
      await this.service.boot((p, text) => {
        if (this.alive(t)) this.set({ splash: { progress: p, text } });
      });
    } catch {
      // The start screen is informational only; a failure there must not leave the user on it.
    }
    if (this.alive(t)) this.set({ screen: 'login', login: { text: 'Noch nicht angemeldet.' } });
  }

  async login(): Promise<void> {
    if (this.state.screen !== 'login' || this.state.busy) return;
    const t = this.cancel();
    this.set({ busy: true });
    let r;
    try {
      r = await this.service.login(text => {
        if (this.alive(t)) this.set({ login: { text } });
      });
    } catch {
      r = { ok: false as const, error: errorFor('E_INTERNAL') };
    }
    if (!this.alive(t)) return;
    if (!r.ok) {
      this.set({ busy: false, login: { text: `${r.error.code} · ${r.error.message}` } });
      return;
    }
    this.set({
      busy: false,
      login: { text: `Angemeldet als ${r.value.user}` },
      account: { name: r.value.user, avatar: r.value.avatar ?? null },
    });
    void this.runGuildCheck(t);
  }

  private async runGuildCheck(loginToken: number): Promise<void> {
    if (!this.alive(loginToken)) return;
    const t = this.cancel();
    this.set({
      busy: true,
      screen: 'guild',
      guild: { text: 'Server-Mitgliedschaft wird geprüft…', inviteUrl: '', pollsLeft: 60 },
    });

    let r;
    try {
      r = await withTimeout(this.service.checkGuild());
    } catch {
      if (!this.alive(t)) return;
      this.showError(E_TIMEOUT, () => void this.runGuildCheck(t), () => this.toLogin());
      return;
    }
    if (!this.alive(t)) return;

    if (!r.ok) {
      this.showError(r.error, () => void this.runGuildCheck(t), () => this.toLogin());
      return;
    }

    if (r.value.isMember) {
      this.afterMembership(r.value.licence);
      return;
    }

    this.set({
      busy: false,
      guild: { text: 'Du bist noch kein Mitglied. Tritt dem Server bei.', inviteUrl: r.value.inviteUrl, pollsLeft: 60 },
    });
    void this.pollGuild(t, 60, r.value.inviteUrl);
  }

  private async pollGuild(token: number, pollsLeft: number, inviteUrl: string): Promise<void> {
    if (!this.alive(token) || pollsLeft <= 0) {
      if (this.alive(token)) {
        this.showError(
          { code: 'E_GUILD_TIMEOUT', message: 'Zeitüberschreitung. Tritt dem Server bei und versuche es erneut.' },
          () => void this.runGuildCheck(token),
          () => this.toLogin(),
        );
      }
      return;
    }

    // Cancellable 5-second wait: cleared in cancel() so navigation away stops the loop immediately.
    await new Promise<void>(resolve => {
      this.guildPollTimer = setTimeout(() => {
        this.guildPollTimer = null;
        resolve();
      }, 5_000);
    });
    if (!this.alive(token)) return;

    this.set({ guild: { ...this.state.guild, pollsLeft: pollsLeft - 1 } });

    let r;
    try {
      r = await withTimeout(this.service.checkGuild());
    } catch {
      if (!this.alive(token)) return;
      this.showError(E_TIMEOUT, () => void this.runGuildCheck(token), () => this.toLogin());
      return;
    }
    if (!this.alive(token)) return;

    if (!r.ok) {
      this.showError(r.error, () => void this.runGuildCheck(token), () => this.toLogin());
      return;
    }

    if (r.value.isMember) {
      this.afterMembership(r.value.licence);
      return;
    }

    void this.pollGuild(token, pollsLeft - 1, inviteUrl);
  }

  /** A running licence skips the key screen; any other status decides what the user sees next. */
  private afterMembership(licence: { status: LicenceStatus; expiresAt: number | null }): void {
    switch (licence.status) {
      case 'active':
        this.setLicenceEnd(licence.expiresAt);
        this.set({ busy: false, ready: { text: '', expiresInDays: daysLeft(licence.expiresAt) } });
        void this.runPreflight();
        return;
      case 'expired':
        this.toLicense(LICENCE_TEXT.expired);
        return;
      case 'revoked':
        this.showError(errorFor('E_LICENCE_REVOKED'), null, () => this.toLogin());
        return;
      case 'hwid_mismatch':
        this.showError(errorFor('E_HWID_MISMATCH'), null, () => this.toLogin());
        return;
      default:
        this.toLicense(LICENCE_TEXT.none);
    }
  }

  /** Opens a licence ticket via the service. Returns the thread URL to open, or null. */
  async requestLicence(): Promise<string | null> {
    if (this.state.screen !== 'license' || this.state.busy) return null;
    const t = this.cancel();
    this.set({ busy: true, license: { text: 'Ticket wird geöffnet…', error: '' } });
    let r;
    try {
      r = await withTimeout(this.service.requestLicence());
    } catch {
      r = { ok: false as const, error: E_TIMEOUT };
    }
    if (!this.alive(t)) return null;
    // A URL outside the allowlist is never opened, so it must not be reported as opened.
    if (r.ok && !isAllowedExternalUrl(r.value.url)) r = { ok: false as const, error: errorFor('E_INTERNAL') };
    if (!r.ok) {
      if (r.error.code === 'E_TOKEN_EXPIRED') {
        this.showError(r.error, null, () => this.toLogin());
      } else {
        this.set({ busy: false, license: { text: '', error: `${r.error.code} · ${r.error.message}` } });
      }
      return null;
    }
    this.set({ busy: false, license: { text: 'Ticket in Discord geöffnet.', error: '' } });
    return r.value.url;
  }

  async redeem(key: string): Promise<void> {
    if (this.state.screen !== 'license' || this.state.busy) return;
    if (!LICENSE_PATTERN.test(key)) {
      this.set({ license: { ...this.state.license, error: 'Format: XXXX-XXXX-XXXX, nur Buchstaben und Ziffern.' } });
      return;
    }
    const t = this.cancel();
    this.set({ busy: true, license: { text: 'Hardware wird geprüft…', error: '' } });

    const hwid = await computeHwid();
    if (!this.alive(t)) return;
    if (!hwid.ok) {
      this.set({ busy: false, license: { text: 'Hardware-Prüfung fehlgeschlagen.', error: `${hwid.error.code} · ${hwid.error.message}` } });
      return;
    }

    this.set({ license: { text: 'Schlüssel wird geprüft…', error: '' } });
    let r;
    try {
      r = await withTimeout(this.service.redeem(key, hwid.value.hash));
    } catch {
      if (!this.alive(t)) return;
      this.showError(E_TIMEOUT, null, () => this.toLicense());
      return;
    }
    if (!this.alive(t)) return;
    if (!r.ok) {
      if (r.error.code === 'E_TOKEN_EXPIRED') {
        // The session is gone: only a new login helps, so "Zurück" must lead there.
        this.showError(r.error, null, () => this.toLogin());
      } else if (INLINE_LICENSE_ERRORS.includes(r.error.code)) {
        this.set({ busy: false, license: { text: 'Prüfung abgeschlossen.', error: `${r.error.code} · ${r.error.message}` } });
      } else {
        this.showError(r.error, null, () => this.toLicense());
      }
      return;
    }
    const days = r.value.expiresInDays;
    this.setLicenceEnd(r.value.expiresAt !== undefined ? r.value.expiresAt
      : days === null ? null : Math.floor(Date.now() / 1000) + days * 86400);
    this.set({ busy: false, ready: { text: '', expiresInDays: days } });
    void this.runPreflight();
  }

  /** Puts the licence end next to the profile in the title bar. null = lifetime. */
  private setLicenceEnd(endsAt: number | null): void {
    if (this.state.account) this.set({ account: { ...this.state.account, licenceEndsAt: endsAt } });
  }

  retryPreflight(): void {
    if (this.state.screen !== 'preflight' || this.state.busy) return;
    void this.runPreflight(this.lastFailedCheckId);
  }

  private async runPreflight(resumeFrom?: CheckId): Promise<void> {
    const t = this.cancel();
    const startedAt = Date.now();
    const checks = pendingChecks();
    this.set({ busy: true, screen: 'preflight', preflight: { text: 'Dein System wird geprüft…', checks, failed: false } });
    let r;
    try {
      r = await this.service.preflight((c: PreflightCheck) => {
        if (!this.alive(t)) return;
        const next = this.state.preflight.checks.map(x => (x.id === c.id ? c : x));
        const text = c.status === 'running' ? `Prüfe ${c.label}…` : this.state.preflight.text;
        this.set({ preflight: { ...this.state.preflight, checks: next, text } });
      }, resumeFrom);
    } catch {
      r = { ok: false as const, error: errorFor('E_INTERNAL') };
    }
    if (!this.alive(t)) return;
    if (!r.ok) {
      const failedCheck = this.state.preflight.checks.find(c => c.status === 'fail');
      this.lastFailedCheckId = failedCheck?.id;
      this.log('warn', 'vorprüfung fehlgeschlagen', { code: r.error.code, check: failedCheck?.id });
      this.set({
        busy: false,
        preflight: { ...this.state.preflight, failed: true, text: `${r.error.code} · ${r.error.message}` },
      });
      return;
    }
    this.lastFailedCheckId = undefined;
    this.set({ busy: false, preflight: { ...this.state.preflight, text: preflightSummary(this.state.preflight.checks) } });
    const hold = Math.max(PREFLIGHT_RESULT_MS, PREFLIGHT_MIN_MS - (Date.now() - startedAt));
    setTimeout(() => {
      if (this.alive(t)) void this.runDownload();
    }, hold);
  }

  private runDownload(awaitReady = false): Promise<void> {
    let resolveOuter!: () => void;
    const outer = new Promise<void>(res => { resolveOuter = res; });

    void (async () => {
      const t = this.cancel();
      const abort = new AbortController();
      this.abort = abort;
      this.set({ busy: true, screen: 'download', download: { ...emptyDownload(), text: 'Verbindung wird aufgebaut…' } });
      let r;
      try {
        r = await this.service.download(p => {
          if (!this.alive(t)) return;
          const text =
            p.checksum === 'verifying' ? 'Prüfsumme wird verifiziert…'
            : p.checksum === 'valid' ? 'Download vollständig und geprüft.'
            : p.checksum === 'invalid' ? 'Prüfsumme stimmt nicht überein.'
            : 'Dateien werden heruntergeladen…';
          this.set({ download: { ...p, text } });
        }, abort.signal);
      } catch {
        resolveOuter();
        if (!this.alive(t)) return; // navigated away — expected abort
        this.set({ busy: false });
        this.showError(E_TIMEOUT, () => void this.runDownload(), () => this.toReady());
        return;
      }
      if (!this.alive(t)) { resolveOuter(); return; }
      if (!r.ok) {
        resolveOuter();
        // Back leads to the start button, not straight into another download of the same thing.
        this.showError(downloadError(r.error), () => void this.runDownload(), () => this.toReady());
        return;
      }
      if (!awaitReady) resolveOuter();
      setTimeout(() => {
        if (!this.alive(t)) { if (awaitReady) resolveOuter(); return; }
        this.set({ busy: false, screen: 'ready', ready: { ...this.state.ready, text: 'Installation geprüft und bereit.' } });
        this.hasRun = true;
        if (awaitReady) resolveOuter();
      }, 500);
    })();

    return outer;
  }

  /** From the start button: only on the ready screen. Retries from the error screen use runLaunch. */
  async launch(): Promise<void> {
    if (this.state.screen !== 'ready' || this.state.busy) return;
    await this.runLaunch();
  }

  private async runLaunch(): Promise<void> {
    if (this.state.busy) return;
    if (!this.hasRun) {
      await this.runDownload(true);
      if (!this.hasRun || this.state.screen !== 'ready') return;
    }
    const t = this.cancel();
    const abort = new AbortController();
    this.abort = abort;
    const backToReady = () => this.toReady();

    // Phase 1: waitForTarget — up to 10 minutes; shown on 'waiting' screen.
    this.set({ busy: true, screen: 'waiting', waiting: { text: 'Starte DayZ und tritt einem Server bei.' } });
    let waitResult;
    try {
      waitResult = await this.service.waitForTarget(abort.signal);
    } catch {
      waitResult = { ok: false as const, error: errorFor('E_INTERNAL') };
    }
    if (!this.alive(t)) return;
    if (!waitResult.ok) {
      this.hasRun = false; // service already nulled currentRun
      this.showError(waitResult.error, () => void this.runLaunch(), backToReady);
      return;
    }

    // Phase 2: launch — must complete within SERVICE_TIMEOUT_MS.
    let r: import('../types').Result<void>;
    try {
      r = await withTimeout(
        this.service.launch(err => {
          // Arrives out-of-band when the heartbeat ends the payload.
          if (this.alive(t)) this.afterSessionEnd(err);
        }),
      );
    } catch {
      if (!this.alive(t)) return;
      // The run is discarded by the service on any launch failure: the next try downloads again.
      this.hasRun = false;
      this.showError(E_TIMEOUT, () => void this.runLaunch(), backToReady);
      return;
    }
    if (!this.alive(t)) return;
    if (!r.ok) {
      this.hasRun = false;
      this.showError(r.error, () => void this.runLaunch(), backToReady);
      return;
    }

    // Payload is running; stay on 'waiting' until heartbeat ends (session lost → toLogin).
    this.set({ busy: false, waiting: { text: 'DayZ läuft. Viel Spaß!' } });
  }

  /**
   * Why the running session stopped decides what the user sees: a run-out licence leads to the
   * key screen (the login is still valid), a lock or a lost membership is shown with its code,
   * anything else (session gone, payload quit) needs a new login.
   */
  private afterSessionEnd(err: ServiceError): void {
    this.hasRun = false;
    switch (err.code) {
      case 'E_LICENCE_EXPIRED':
        if (this.state.account) this.set({ account: { ...this.state.account, licenceEndsAt: undefined } });
        this.toLicense(LICENCE_TEXT.expired);
        return;
      case 'E_LICENCE_REVOKED':
      case 'E_HWID_MISMATCH':
      case 'E_GUILD_MISSING':
      case 'E_BANNED':
        this.showError(errorFor(err.code), null, () => this.toLogin());
        return;
      default:
        this.toLogin();
    }
  }

  /** Cancels an active waitForTarget; navigates back to 'ready'. */
  cancelWait(): void {
    if (this.state.screen !== 'waiting') return;
    // cancel() increments generation and aborts the AbortController.
    // launch() will exit via !alive(t) without updating state, so we must do it here.
    this.cancel();
    this.hasRun = false; // service will null currentRun when it sees the abort
    this.set({ busy: false, screen: 'ready', ready: { ...this.state.ready, text: '' } });
  }

  errorRetry(): void {
    if (this.state.screen === 'error') this.onErrorRetry?.();
  }

  errorBack(): void {
    if (this.state.screen === 'error') this.onErrorBack?.();
  }

  /**
   * Central retry gate: the retry button is only offered for codes in RETRYABLE_ERRORS.
   * All callers pass their retry action; this method decides whether to expose it.
   */
  private showError(e: ServiceError, retry: (() => void) | null, back: (() => void) | null): void {
    // Code and screen only: the message is our own text, the server's details never reach the log.
    this.log('error', 'fehler angezeigt', { code: e.code, from: this.state.screen });
    const canRetry = !!retry && RETRYABLE_ERRORS.includes(e.code);
    this.onErrorRetry = canRetry ? retry : null;
    this.onErrorBack = back;
    this.set({
      busy: false,
      screen: 'error',
      error: { code: e.code, message: e.message, canRetry, canGoBack: !!back },
    });
  }

  /** The start screen; a start from here downloads again when nothing is ready yet. */
  private toReady(): void {
    this.cancel();
    this.set({ busy: false, screen: 'ready', ready: { ...this.state.ready, text: '' } });
  }

  private toLicense(text = LICENCE_TEXT.none): void {
    this.cancel();
    this.set({ busy: false, screen: 'license', license: { text, error: '' } });
  }

  private toLogin(): void {
    this.cancel();
    this.set({ busy: false, screen: 'login', account: null, login: { text: 'Noch nicht angemeldet.' } });
  }

  // ── Dev only ───────────────────────────────────────────────────────────────

  setScenario(scenario: ScenarioName): void {
    this.state = { ...this.state, dev: { ...this.state.dev, scenario } };
    void this.start();
  }

  /** Puts a representative, static state on screen so every screen is one click away. */
  jumpTo(screen: ScreenName): void {
    if (!this.samples) return;
    this.cancel();
    this.hasRun = screen === 'ready' || screen === 'waiting';
    const base = initialState(this.state.dev.enabled, this.state.dev.scenario);
    if (screen === 'error') {
      this.onErrorRetry = () => void this.runDownload();
      this.onErrorBack = () => void this.runPreflight();
    }
    this.state = { ...base, ...structuredClone(this.samples[screen]), screen };
    this.set({});
  }
}
