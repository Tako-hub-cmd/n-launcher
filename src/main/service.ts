// LauncherService backed by the Worker for login, guild membership, licence and tickets.
// Download, waitForTarget and launch use PayloadManager directly.
import crypto from 'node:crypto';
import path from 'node:path';
import type { LauncherService, LicenceStatus, Result } from '../types';
import { daysLeft } from '../types';
import type { ApiClient, FetchFn } from './api';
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

/** Keeps the manager and the materialize output together so launch() can use them. */
interface ActiveRun {
  manager: PayloadManager;
  filePath: string;
}

export interface WorkerServiceDeps extends Omit<AuthDeps, 'api'> {
  api: ApiClient;
  fetchFn: FetchFn;
}

/** Returned from createWorkerService; dispose() cleans up any active PayloadManager. */
export interface WorkerService {
  service: LauncherService;
  dispose: () => Promise<void>;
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

  async function disposeRun(): Promise<void> {
    const r = currentRun;
    currentRun = null;
    if (r) await r.manager.cleanup();
  }

  const service: LauncherService = {
    ...rest,

    async login(onStatus) {
      session = null;
      const r = await login(deps, onStatus);
      if (!r.ok) return r;
      session = r.value;
      return { ok: true, value: { user: r.value.user } };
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

    async redeem(key, hwid): Promise<Result<{ expiresInDays: number | null }>> {
      if (!session) return expired;
      const r = await deps.api.post<RedeemResponse>('/licence/redeem', { token: session.token, hwid, body: { key } });
      if (!r.ok) return r;
      return { ok: true, value: { expiresInDays: daysLeft(r.value.expiresAt ?? null) } };
    },

    async requestLicence(): Promise<Result<{ url: string }>> {
      if (!session) return expired;
      const r = await deps.api.post<TicketResponse>('/tickets', { token: session.token });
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

  return { service, dispose: disposeRun };
}
