// Client for the n-launcher Worker. No Electron import: main.ts passes Electron's net.fetch,
// tests pass a plain fetch. Every failure becomes a Result with a code from contract.json.
import type { Result, ServiceError } from '../types';
import { ERROR_TABLE } from './errors';

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface RequestOptions {
  body?: unknown;
  /** Session token from /auth/discord/callback. Sent as Bearer, never logged. */
  token?: string;
  hwid?: string;
}

export interface ApiClient {
  get<T>(path: string, opts?: RequestOptions): Promise<Result<T>>;
  post<T>(path: string, opts?: RequestOptions): Promise<Result<T>>;
}

const TIMEOUT_MS = 15_000;

/** The Worker answers in English for logs; the user sees the German sentence from errors.ts. */
export function toServiceError(code: string): ServiceError {
  return { code, message: ERROR_TABLE[code]?.message ?? 'Unerwartete Antwort vom Server.' };
}

const NETWORK: ServiceError = { code: 'E_TIMEOUT', message: 'Keine Verbindung zum Server. Prüfe deine Internetverbindung.' };

export function createApi(baseUrl: string, fetchFn: FetchFn, timeoutMs = TIMEOUT_MS): ApiClient {
  async function request<T>(method: 'GET' | 'POST', path: string, opts: RequestOptions = {}): Promise<Result<T>> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`;
    if (opts.hwid) headers['X-HWID'] = opts.hwid;

    let res: Response;
    try {
      res = await fetchFn(baseUrl + path, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
    } catch {
      return { ok: false, error: NETWORK };
    }

    let data: unknown;
    try {
      data = await res.json();
    } catch {
      return { ok: false, error: toServiceError(res.status === 429 ? 'E_RATE_LIMIT' : 'E_INTERNAL') };
    }

    const d = data as { ok?: unknown; error?: { code?: unknown } };
    if (res.ok && d.ok === true) return { ok: true, value: data as T };
    const code = typeof d.error?.code === 'string' ? d.error.code : 'E_INTERNAL';
    return { ok: false, error: toServiceError(code) };
  }

  return {
    get: (path, opts) => request('GET', path, opts),
    post: (path, opts) => request('POST', path, opts),
  };
}
