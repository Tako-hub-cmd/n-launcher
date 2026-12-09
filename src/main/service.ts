// LauncherService backed by the Worker for login, guild membership, licence and tickets.
// Preflight, download and launch have no Worker routes yet: they come from `rest`
// (the mock today) until those routes exist.
import type { LauncherService, LicenceStatus, Result } from '../types';
import { daysLeft } from '../types';
import type { ApiClient } from './api';
import { toServiceError } from './api';
import { login, type AuthDeps, type LoginSession } from './auth';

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

export function createWorkerService(
  rest: LauncherService,
  deps: Omit<AuthDeps, 'api'> & { api: ApiClient },
): LauncherService {
  // Session token: process memory only, never written to disk or logged.
  let session: LoginSession | null = null;
  const expired = { ok: false as const, error: toServiceError('E_TOKEN_EXPIRED') };

  return {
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
  };
}
