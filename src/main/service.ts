// LauncherService backed by the Worker for login, guild membership, licence and tickets.
// Download, waitForTarget and launch use PayloadManager directly.
import crypto from 'node:crypto';
import path from 'node:path';
import type { LauncherService, LicenceStatus, Result } from '../types';
import { CHECK_DEFS, daysLeft } from '../types';
import { checkSystem, nexusDataDir } from './system-check';
import type { ApiClient, FetchFn } from './api';
import { Buffer } from 'node:buffer';
import { toServiceError } from './api';
import { login, type AuthDeps, type LoginSession } from './auth';
import { PayloadManager, sweepOrphanRunDirs } from './payload';

/** Times are unix seconds; licence is only set while licenceStatus is 'active'. */
interface ValidateResponse {
  tier: string;
  expiresAt: number;
  admin: boolean;
  licenceStatus?: LicenceStatus;
  licence?: { tier: string; expiresAt: number | null } | null;
}
interface RedeemResponse { tier: string; expiresAt: number | null }
interface TicketResponse { url: string }

const LICENCE_STATUSES: readonly LicenceStatus[] = ['none', 'active', 'expired', 'revoked', 'hwid_mismatch'];
const NO_LICENCE = { status: 'none' as LicenceStatus, expiresAt: null };

function licenceOf(v: ValidateResponse): { status: LicenceStatus; expiresAt: number | null } {
  const status = LICENCE_STATUSES.includes(v.licenceStatus as LicenceStatus) ? v.licenceStatus as LicenceStatus : 'none';
  return { status, expiresAt: status === 'active' ? v.licence?.expiresAt ?? null : null };
}

function nexusLogPath(): string {
  return path.join(
    process.env['LOCALAPPDATA'] ?? process.env['TEMP'] ?? 'C:\\Temp',
    'Nexus', 'payload.log',
  );
}

const NEXUS_ENDPOINT = 'http://127.0.0.1';

// The Worker session lives 15 minutes and is extended only by POST /auth/refresh. Without this,
// a launcher left open (or a game session) would lose its login after 15 minutes.
const SESSION_REFRESH_MS = 10 * 60 * 1000;

const AVATAR_TIMEOUT_MS = 4000;
const AVATAR_MAX_BYTES = 256 * 1024;

/**
 * The Discord profile picture as a data: URI, so the renderer needs no network access.
 * Only Discord's CDN is asked, with an id and hash that passed a strict check; on any problem
 * the renderer shows the initial letter instead.
 */
export async function loadAvatar(fetchFn: FetchFn, userId: string, hash: string | null): Promise<string | null> {
  if (!/^\d{1,20}$/.test(userId)) return null;
  let url: string;
  if (hash === null) {
    url = `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(userId) >> 22n) % 6n)}.png`;
  } else if (/^(a_)?[0-9a-f]{32}$/.test(hash)) {
    url = `https://cdn.discordapp.com/avatars/${userId}/${hash}.png?size=64`;
  } else {
    return null;
  }
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(AVATAR_TIMEOUT_MS) });
    if (!res.ok || res.headers.get('content-type')?.split(';')[0]?.trim() !== 'image/png') return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > AVATAR_MAX_BYTES) return null;
    return `data:image/png;base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

/** Keeps the manager and the materialize output together so launch() can use them. */
interface ActiveRun {
  manager: PayloadManager;
  filePath: string;
}

export interface WorkerServiceDeps extends Omit<AuthDeps, 'api'> {
  api: ApiClient;
  fetchFn: FetchFn;
  /** Origin of the Worker, for the clock check (Date header of GET /health). */
  apiBase?: string;
  /** Replaces the real system check — for tests. */
  systemCheck?: () => Promise<Result<string>>;
}

const CLOCK_TIMEOUT_MS = 4000;

/** Server time from the Date header of GET /health; null when unreachable. */
async function serverTimeMs(fetchFn: FetchFn, apiBase: string | undefined): Promise<number | null> {
  if (!apiBase) return null;
  try {
    const res = await fetchFn(`${apiBase}/health`, { signal: AbortSignal.timeout(CLOCK_TIMEOUT_MS) });
    const t = Date.parse(res.headers.get('date') ?? '');
    return Number.isFinite(t) ? t : null;
  } catch {
    return null;
  }
}

/**
 * Device checks (DMA hardware) are not part of this build: their rows say so instead of
 * showing results that were never measured.
 */
const NOT_CHECKED = 'Nicht geprüft · in dieser Version nicht enthalten';

/** Returned from createWorkerService; dispose() cleans up any active PayloadManager. */
export interface WorkerService {
  service: LauncherService;
  dispose: () => Promise<void>;
  /** Call on powerMonitor 'resume'. */
  resume: () => void;
}

export function createWorkerService(
  rest: LauncherService,
  deps: WorkerServiceDeps,
): WorkerService {
  // Session token: process memory only, never written to disk or logged.
  let session: LoginSession | null = null;
  const expired = { ok: false as const, error: toServiceError('E_TOKEN_EXPIRED') };

  // One ActiveRun per run; replaced on each new download.
  let currentRun: ActiveRun | null = null;
  let refreshTimer: ReturnType<typeof setInterval> | null = null;

  function stopRefresh(): void {
    if (refreshTimer !== null) clearInterval(refreshTimer);
    refreshTimer = null;
  }

  // Keeps the session alive while the launcher is open. A failed refresh is not fatal here:
  // the next call that needs the session reports E_TOKEN_EXPIRED and the flow asks for a login.
  // The Worker extends a session only for the device it belongs to, so X-HWID is sent along.
  async function refreshNow(token: string): Promise<void> {
    try {
      const hwid = await deps.hwid();
      const r = await deps.api.post<{ expiresAt: number }>('/auth/refresh', { token, ...(hwid ? { hwid } : {}) });
      if (!r.ok && (r.error.code === 'E_TOKEN_EXPIRED' || r.error.code === 'E_HWID_MISMATCH')) stopRefresh();
    } catch { /* network: try again next interval */ }
  }

  function startRefresh(token: string): void {
    stopRefresh();
    refreshTimer = setInterval(() => { void refreshNow(token); }, SESSION_REFRESH_MS);
    refreshTimer.unref?.();
  }

  /** After sleep or hibernation: extend at once instead of waiting for the next interval. */
  function resume(): void {
    if (session && refreshTimer !== null) void refreshNow(session.token);
    currentRun?.manager.resumeFromSleep();
  }

  async function disposeRun(): Promise<void> {
    const r = currentRun;
    currentRun = null;
    if (r) await r.manager.cleanup();
  }

  async function dispose(): Promise<void> {
    stopRefresh();
    await disposeRun();
  }

  const service: LauncherService = {
    ...rest,

    async login(onStatus) {
      session = null;
      stopRefresh();
      const r = await login(deps, onStatus);
      if (!r.ok) return r;
      session = r.value;
      startRefresh(r.value.token);
      const avatar = await loadAvatar(deps.fetchFn, r.value.userId, r.value.avatar);
      return { ok: true, value: { user: r.value.user, avatar } };
    },

    async checkGuild() {
      if (!session) return expired;
      const hwid = await deps.hwid();
      if (!hwid) return { ok: false, error: toServiceError('E_HWID_MISMATCH') };
      const r = await deps.api.get<ValidateResponse>('/session/validate', { token: session.token, hwid });
      if (r.ok) return { ok: true, value: { isMember: true, inviteUrl: session.inviteUrl, licence: licenceOf(r.value) } };
      if (r.error.code === 'E_GUILD_MISSING') {
        return { ok: true, value: { isMember: false, inviteUrl: session.inviteUrl, licence: NO_LICENCE } };
      }
      return r;
    },

    async redeem(key, hwid): Promise<Result<{ expiresInDays: number | null; expiresAt: number | null }>> {
      if (!session) return expired;
      const r = await deps.api.post<RedeemResponse>('/licence/redeem', { token: session.token, hwid, body: { key } });
      if (!r.ok) return r;
      const expiresAt = r.value.expiresAt ?? null;
      return { ok: true, value: { expiresInDays: daysLeft(expiresAt), expiresAt } };
    },

    async preflight(onCheck) {
      onCheck({ id: 'platform', label: CHECK_DEFS[0]!.label, detail: 'Wird geprüft…', status: 'running' });
      let r: Result<string>;
      try {
        r = await (deps.systemCheck ?? (() => checkSystem({
          dataDir: nexusDataDir(),
          serverTimeMs: () => serverTimeMs(deps.fetchFn, deps.apiBase),
        })))();
      } catch {
        r = { ok: false, error: toServiceError('E_INTERNAL') };
      }
      if (!r.ok) {
        onCheck({ id: 'platform', label: CHECK_DEFS[0]!.label, detail: r.error.message, status: 'fail' });
        return r;
      }
      onCheck({ id: 'platform', label: CHECK_DEFS[0]!.label, detail: r.value, status: 'pass' });
      for (const { id, label } of CHECK_DEFS.slice(1)) {
        onCheck({ id, label, detail: NOT_CHECKED, status: 'skipped' });
      }
      return { ok: true, value: undefined };
    },

    async requestLicence(): Promise<Result<{ url: string }>> {
      if (!session) return expired;
      const hwid = await deps.hwid();
      if (!hwid) return { ok: false, error: toServiceError('E_HWID_MISMATCH') };
      const r = await deps.api.post<TicketResponse>('/tickets', { token: session.token, hwid });
      if (!r.ok) return r;
      return { ok: true, value: { url: r.value.url } };
    },

    async download(onProgress, signal): Promise<Result<void>> {
      if (!session) return expired;
      const hwid = await deps.hwid();
      if (!hwid) return { ok: false, error: toServiceError('E_HWID_MISMATCH') };

      await disposeRun();

      const sessionId = crypto.randomUUID();
      const nonce = crypto.randomBytes(32).toString('base64');

      const manager = new PayloadManager({
        api: deps.api,
        fetchFn: deps.fetchFn,
        sessionToken: session.token,
        hwid,
        sessionId,
        nonce,
        endpoint: NEXUS_ENDPOINT,
        logPath: nexusLogPath(),
        onProgress,
      });

      // Sweep orphans now that we have a sessionId.
      sweepOrphanRunDirs(sessionId);

      const manifestResult = await manager.fetchManifest();
      if (!manifestResult.ok) { await manager.cleanup(); return manifestResult; }

      const manifest = manifestResult.value;

      // Parse key envelope from base64 JSON before passing to decrypt.
      let envelope: { serverPublic: string; nonce: string };
      try {
        envelope = JSON.parse(Buffer.from(manifest.keyEnvelope, 'base64').toString('utf8')) as { serverPublic: string; nonce: string };
      } catch {
        await manager.cleanup();
        return { ok: false, error: toServiceError('E_INTERNAL') };
      }

      const dlResult = await manager.download(signal);
      if (!dlResult.ok) { await manager.cleanup(); return dlResult; }

      const decResult = await manager.decrypt(dlResult.value, envelope);
      if (!decResult.ok) { await manager.cleanup(); return decResult; }

      const matResult = await manager.materialize(decResult.value);
      if (!matResult.ok) { await manager.cleanup(); return matResult; }

      currentRun = { manager, filePath: matResult.value };
      return { ok: true, value: undefined };
    },

    async waitForTarget(signal): Promise<Result<void>> {
      if (!currentRun) return { ok: false, error: toServiceError('E_INTERNAL') };
      const result = await currentRun.manager.waitForTarget(undefined, signal);
      if (!result.ok) {
        // waitForTarget already called cleanup() on timeout/abort; mark run dead.
        currentRun = null;
      }
      return result;
    },

    async launch(onSessionEnd): Promise<Result<void>> {
      if (!currentRun) return { ok: false, error: toServiceError('E_INTERNAL') };
      const { manager, filePath } = currentRun;

      // Start the heartbeat server — long-lived promise, runs in the background.
      const done = manager.heartbeat();

      // Wait for server to bind so the port is set before the payload reads it.
      await manager.heartbeatReady;

      const port = manager.getHeartbeatPort();
      if (port === null) {
        // Server failed to bind (error handler set abortReason; heartbeatReady resolved).
        currentRun = null;
        // cleanup already called by error handler inside heartbeat()
        return { ok: false, error: toServiceError('E_INTERNAL') };
      }

      // Spawn the payload. The manager injects NEXUS_HEARTBEAT_PORT from its own port field.
      const launchResult = await manager.launch(filePath, {});
      if (!launchResult.ok) {
        currentRun = null;
        await manager.cleanup();
        return launchResult;
      }

      // Heartbeat runs in the background; when the session ends, notify the flow.
      void done.then(r => {
        currentRun = null;
        if (!r.ok) onSessionEnd(r.error);
      });

      return { ok: true, value: undefined };
    },
  };

  return { service, dispose, resume };
}
