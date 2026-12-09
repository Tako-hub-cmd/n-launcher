// LauncherService backed by the Worker for login and guild membership.
// Licence, preflight, download and launch have no Worker routes yet: they come from `rest`
// (the mock today) until those routes exist.
import type { LauncherService, Result } from '../types';
import type { ApiClient } from './api';
import { toServiceError } from './api';
import { login, type AuthDeps, type LoginSession } from './auth';

interface ValidateResponse { tier: string; expiresAt: number; admin: boolean }

export function createWorkerService(
  rest: LauncherService,
  deps: Omit<AuthDeps, 'api'> & { api: ApiClient },
): LauncherService {
  // Session token: process memory only, never written to disk or logged.
  let session: LoginSession | null = null;

  return {
    ...rest,

    async login(onStatus) {
      session = null;
      const r = await login(deps, onStatus);
      if (!r.ok) return r;
      session = r.value;
      return { ok: true, value: { user: r.value.user } };
    },

    async checkGuild(): Promise<Result<{ isMember: boolean; inviteUrl: string }>> {
      if (!session) return { ok: false, error: toServiceError('E_TOKEN_EXPIRED') };
      const hwid = await deps.hwid();
      if (!hwid) return { ok: false, error: toServiceError('E_HWID_MISMATCH') };
      const r = await deps.api.get<ValidateResponse>('/session/validate', { token: session.token, hwid });
      if (r.ok) return { ok: true, value: { isMember: true, inviteUrl: session.inviteUrl } };
      if (r.error.code === 'E_GUILD_MISSING') return { ok: true, value: { isMember: false, inviteUrl: session.inviteUrl } };
      return r;
    },
  };
}
