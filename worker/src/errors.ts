export type ApiErrorCode =
  | 'E_AUTH_CODE'
  | 'E_AUTH_STATE'
  | 'E_AUTH_TIMEOUT'
  | 'E_TOKEN_EXPIRED'
  | 'E_GUILD_MISSING'
  | 'E_FORBIDDEN'
  | 'E_HWID_MISMATCH'
  | 'E_LICENCE_INVALID'
  | 'E_LICENCE_EXPIRED'
  | 'E_LICENCE_REVOKED'
  | 'E_SCOPE_MISSING'
  | 'E_RATE_LIMIT'
  | 'E_TIMEOUT'
  | 'E_INTERNAL';

const STATUS: Record<ApiErrorCode, number> = {
  E_AUTH_CODE:     400,
  E_AUTH_STATE:    400,
  E_AUTH_TIMEOUT:  400,
  E_TOKEN_EXPIRED: 401,
  E_GUILD_MISSING: 403,
  E_FORBIDDEN:     403,
  E_HWID_MISMATCH: 403,
  E_LICENCE_INVALID: 400,
  E_LICENCE_EXPIRED: 403,
  E_LICENCE_REVOKED: 403,
  E_SCOPE_MISSING: 403,
  E_RATE_LIMIT:    429,
  E_TIMEOUT:       504,
  E_INTERNAL:      500,
};

export function apiError(code: ApiErrorCode, message?: string): Response {
  return Response.json(
    { ok: false, error: { code, message: message ?? code } },
    { status: STATUS[code] },
  );
}

// Thrown internally; caught at the router level.
export class ApiException extends Error {
  constructor(
    public readonly code: ApiErrorCode,
    message?: string,
  ) {
    super(message ?? code);
  }
}
