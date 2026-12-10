import type {
  AppState,
  CheckId,
  DownloadProgress,
  LauncherService,
  PreflightCheck,
  Result,
  ScenarioName,
  ScreenName,
  ServiceError,
} from '../types';
import { CHECK_DEFS, SCENARIOS } from '../types';

// ── Scenario switch ──────────────────────────────────────────────────────────

let current: ScenarioName = 'success';

export function getScenario(): ScenarioName {
  return current;
}

export function setScenario(s: ScenarioName): void {
  if (SCENARIOS.includes(s)) current = s;
}

// ── Mock data ────────────────────────────────────────────────────────────────

export const ERRORS = {
  licenseInvalid: { code: 'E_LICENCE_INVALID', message: 'Dieser Schlüssel ist ungültig oder wurde bereits eingelöst.' },
  licenseExpired: { code: 'E_LICENCE_EXPIRED', message: 'Diese Lizenz ist abgelaufen. Verlängere sie oder löse einen neuen Schlüssel ein.' },
  licenseRevoked: { code: 'E_LICENCE_REVOKED', message: 'Diese Lizenz wurde widerrufen. Wende dich an den Support.' },
  banned: { code: 'E_BANNED', message: 'Dein Account wurde gesperrt. Wende dich an den Support.' },
  hwidMismatch: { code: 'E_HWID_MISMATCH', message: 'Diese Lizenz ist an ein anderes Gerät gebunden. Nutzung auf 2 Geräten pro 30 Tage begrenzt.' },
  hwidQuota: { code: 'E_HWID_QUOTA', message: 'Gerätewechsel-Kontingent aufgebraucht. Wende dich an den Support.' },
  guildMissing: { code: 'E_GUILD_MISSING', message: 'Du bist kein Mitglied unseres Discord-Servers.' },
  network: { code: 'E_TIMEOUT', message: 'Die Verbindung zum Downloadserver wurde unterbrochen. Prüfe deine Internetverbindung.' },
  preflight: { code: 'E_FPGA_INIT', message: 'FPGA konnte nicht initialisiert werden. Trenne das Gerät und schließe es erneut an.' },
} satisfies Record<string, ServiceError>;

const CHECK_RESULTS: Record<CheckId, { pass: string; fail?: string }> = {
  platform: { pass: 'Windows 10 x64, Build 19045' },
  dll: { pass: 'ftd3xx.dll, leechcore.dll, vmm.dll — geladen' },
  ftdi: { pass: 'FTDI D3XX — Gerät gefunden (SN: 12A3B4)' },
  leechcore: { pass: 'LeechCore — Handle geöffnet' },
  fpga: { pass: 'FPGA — initialisiert', fail: 'FPGA — Initialisierung fehlgeschlagen' },
  firmware: { pass: 'Firmware 2.1.4 — aktuell' },
};

const TOTAL_BYTES = 1_976_000_000;
const CHECKSUM = 'sha256 9f2c7a1e…d03b41ab';
const MOCK_INVITE_URL = 'https://discord.gg/nexus-mock';

// ── Helpers ──────────────────────────────────────────────────────────────────

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new Error('aborted'));
    }, { once: true });
  });
}

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = (e: ServiceError): Result<never> => ({ ok: false, error: e });

function progress(received: number, rate: number, checksum: DownloadProgress['checksum']): DownloadProgress {
  return {
    receivedBytes: received,
    totalBytes: TOTAL_BYTES,
    bytesPerSecond: rate,
    checksum,
    checksumValue: checksum === 'valid' ? CHECKSUM : '',
  };
}

// ── Service ──────────────────────────────────────────────────────────────────

export const mockService: LauncherService = {
  async boot(onStep) {
    const steps: Array<[number, string]> = [
      [18, 'Konfiguration wird gelesen…'],
      [42, 'Lokale Dateien werden geprüft…'],
      [68, 'Sitzung wird vorbereitet…'],
      [90, 'Oberfläche wird geladen…'],
      [100, 'Fertig.'],
    ];
    for (const [p, text] of steps) {
      await wait(300);
      onStep(p, text);
    }
    await wait(250);
    return ok(undefined);
  },

  async login(onStatus) {
    onStatus('Discord-Anmeldung wird geöffnet…');
    await wait(500);
    onStatus('Warte auf deine Bestätigung in Discord…');
    await wait(600);
    return ok({ user: 'nutzer#0001' });
  },

  async checkGuild() {
    await wait(400);
    // Always 'none', so every scenario still walks through the key screen.
    const licence = { status: 'none' as const, expiresAt: null };
    if (current === 'guild-missing') {
      return ok({ isMember: false, inviteUrl: MOCK_INVITE_URL, licence });
    }
    return ok({ isMember: true, inviteUrl: MOCK_INVITE_URL, licence });
  },

  async redeem(_key, _hwid) {
    await wait(700);
    switch (current) {
      case 'wrong-license': return fail(ERRORS.licenseInvalid);
      case 'expired': return fail(ERRORS.licenseExpired);
      case 'wrong-hardware': return fail(ERRORS.hwidMismatch);
      default: return ok({ expiresInDays: 27 });
    }
  },

  async requestLicence() {
    await wait(400);
    return ok({ url: 'https://discord.com/channels/1560633581502599311' });
  },

  async preflight(onCheck) {
    for (const { id, label } of CHECK_DEFS) {
      onCheck({ id, label, detail: 'Wird geprüft…', status: 'running' });
      await wait(360);
      const res = CHECK_RESULTS[id];
      if (current === 'preflight-fail' && res.fail) {
        onCheck({ id, label, detail: res.fail, status: 'fail' });
        return fail(ERRORS.preflight);
      }
      onCheck({ id, label, detail: res.pass, status: 'pass' });
    }
    return ok(undefined);
  },

  async download(onProgress, signal) {
    const failAt = current === 'network-error' ? 0.38 : Infinity;
    let received = 0;
    while (received < TOTAL_BYTES) {
      await wait(120, signal);
      const rate = 58_000_000 + Math.random() * 30_000_000;
      received = Math.min(TOTAL_BYTES, received + rate * 0.84);
      if (received / TOTAL_BYTES >= failAt) return fail(ERRORS.network);
      onProgress(progress(received, rate, 'pending'));
    }
    onProgress(progress(TOTAL_BYTES, 0, 'verifying'));
    await wait(700, signal);
    onProgress(progress(TOTAL_BYTES, 0, 'valid'));
    return ok(undefined);
  },

  async waitForTarget(_signal) {
    await wait(1200);
    return ok(undefined);
  },

  async launch(onSessionEnd) {
    await wait(900);
    // Simulate session ending after 3 seconds (mock only).
    setTimeout(() => onSessionEnd({ code: 'E_SESSION_LOST', message: 'Sitzung beendet.' }), 3000);
    return ok(undefined);
  },
};

// ── Static samples for the developer menu's "jump to screen" ─────────────────

function sampleChecks(): PreflightCheck[] {
  let failed = false;
  return CHECK_DEFS.map(({ id, label }) => {
    const res = CHECK_RESULTS[id];
    if (failed) return { id, label, detail: 'Wartet', status: 'pending' };
    if (res.fail) {
      failed = true;
      return { id, label, detail: res.fail, status: 'fail' };
    }
    return { id, label, detail: res.pass, status: 'pass' };
  });
}

// Signed in, no licence yet; and signed in with 27 days or 5 hours left (the warning colour).
const SIGNED_IN = { account: { name: 'nutzer', avatar: null } };
const LICENSED = (seconds: number) => ({
  account: { name: 'nutzer', avatar: null, licenceEndsAt: Math.floor(Date.now() / 1000) + seconds },
});

export const devSamples: Record<ScreenName, Partial<AppState>> = {
  splash: { splash: { progress: 68, text: 'Sitzung wird vorbereitet…' } },
  login: { login: { text: 'Noch nicht angemeldet.' } },
  guild: { ...SIGNED_IN, guild: { text: 'Noch kein Mitglied. Tritt dem Server bei.', inviteUrl: MOCK_INVITE_URL, pollsLeft: 47 } },
  license: { ...SIGNED_IN, license: { text: 'Gib deinen Lizenzschlüssel ein.', error: '' } },
  preflight: {
    ...LICENSED(27 * 86400),
    preflight: { text: `${ERRORS.preflight.code} · ${ERRORS.preflight.message}`, checks: sampleChecks(), failed: true },
  },
  download: { ...LICENSED(27 * 86400), download: { ...progress(TOTAL_BYTES * 0.42, 71_000_000, 'pending'), text: 'Dateien werden heruntergeladen…' } },
  waiting: { ...LICENSED(5 * 3600), waiting: { text: 'Starte DayZ und tritt einem Server bei.' } },
  ready: { ...LICENSED(27 * 86400), ready: { text: 'Installation geprüft und bereit.', expiresInDays: 27 } },
  error: { ...SIGNED_IN, error: { ...ERRORS.network, canRetry: true, canGoBack: true } },
};
