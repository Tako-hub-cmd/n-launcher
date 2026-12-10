// Shared types. Must stay free of Node/Electron imports: the renderer bundles this file.

export type ScreenName = 'splash' | 'login' | 'guild' | 'license' | 'preflight' | 'download' | 'waiting' | 'ready' | 'error';

export const SCREENS: readonly ScreenName[] = ['splash', 'login', 'guild', 'license', 'preflight', 'download', 'waiting', 'ready', 'error'];

export type ScenarioName =
  | 'success'
  | 'guild-missing'
  | 'wrong-license'
  | 'expired'
  | 'wrong-hardware'
  | 'network-error'
  | 'preflight-fail';

export const SCENARIOS: readonly ScenarioName[] = [
  'success',
  'guild-missing',
  'wrong-license',
  'expired',
  'wrong-hardware',
  'network-error',
  'preflight-fail',
];

export const SCENARIO_LABELS: Record<ScenarioName, string> = {
  'success': 'Erfolg',
  'guild-missing': 'Kein Server-Mitglied',
  'wrong-license': 'Falsche Lizenz',
  'expired': 'Lizenz abgelaufen',
  'wrong-hardware': 'Fremde Hardware',
  'network-error': 'Netzwerkfehler',
  'preflight-fail': 'Prüfpunkt fehlgeschlagen',
};

export const LICENSE_PATTERN = /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

// Source of truth is loader/api/contract.json; regenerate with: node scripts/gen-retryable.mjs
export { INLINE_LICENSE_ERRORS, RETRYABLE_ERRORS } from './retryable.generated';

export interface ServiceError {
  code: string;
  message: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: ServiceError };

export type LicenceStatus = 'none' | 'active' | 'expired' | 'revoked' | 'hwid_mismatch';

/** Whole days left until `expiresAt` (unix seconds), rounded up; null = lifetime. */
export function daysLeft(expiresAt: number | null, nowSeconds = Math.floor(Date.now() / 1000)): number | null {
  if (expiresAt === null) return null;
  return Math.max(0, Math.ceil((expiresAt - nowSeconds) / 86400));
}

export type CheckId = 'platform' | 'dll' | 'ftdi' | 'leechcore' | 'fpga' | 'firmware';
/** 'skipped': the check does not exist in this build yet; shown as "nicht geprüft", never as passed. */
export type CheckStatus = 'pending' | 'running' | 'pass' | 'fail' | 'skipped';

export interface PreflightCheck {
  id: CheckId;
  label: string;
  detail: string;
  status: CheckStatus;
}

export const CHECK_DEFS: ReadonlyArray<{ id: CheckId; label: string }> = [
  { id: 'platform', label: 'Plattform' },
  { id: 'dll', label: 'Bibliotheken' },
  { id: 'ftdi', label: 'FTDI-Gerät' },
  { id: 'leechcore', label: 'LeechCore' },
  { id: 'fpga', label: 'FPGA' },
  { id: 'firmware', label: 'Firmware' },
];

export function pendingChecks(): PreflightCheck[] {
  return CHECK_DEFS.map(c => ({ id: c.id, label: c.label, detail: 'Wartet', status: 'pending' as CheckStatus }));
}

export function emptyDownload(): DownloadProgress {
  return { receivedBytes: 0, totalBytes: 0, bytesPerSecond: 0, checksum: 'pending', checksumValue: '' };
}

export type ChecksumStatus = 'pending' | 'verifying' | 'valid' | 'invalid';

export interface DownloadProgress {
  receivedBytes: number;
  totalBytes: number;
  bytesPerSecond: number;
  checksum: ChecksumStatus;
  checksumValue: string;
}

export interface ErrorView {
  code: string;
  message: string;
  canRetry: boolean;
  canGoBack: boolean;
}

/** The signed-in Discord account, shown in the title bar. */
export interface AccountView {
  name: string;
  /** data: URI of the Discord avatar (main process loads it); null = initial letter. */
  avatar: string | null;
  /** Licence end, unix seconds. null = lifetime, undefined = no active licence known yet. */
  licenceEndsAt?: number | null;
}

export interface AppState {
  screen: ScreenName;
  busy: boolean;
  account: AccountView | null;
  splash: { progress: number; text: string };
  login: { text: string };
  guild: { text: string; inviteUrl: string; pollsLeft: number };
  license: { text: string; error: string };
  preflight: { text: string; checks: PreflightCheck[]; failed: boolean };
  download: DownloadProgress & { text: string };
  waiting: { text: string };
  /** null = lifetime licence. */
  ready: { text: string; expiresInDays: number | null };
  error: ErrorView | null;
  dev: { enabled: boolean; scenario: ScenarioName };
}

/**
 * The seam between UI flow and data. The mock implements it today;
 * a real implementation replaces it without touching flow, IPC or renderer.
 */
export interface LauncherService {
  boot(onStep: (progress: number, text: string) => void): Promise<Result<void>>;
  /** avatar: data: URI of the profile picture, when it could be loaded. */
  login(onStatus: (text: string) => void): Promise<Result<{ user: string; avatar?: string | null }>>;
  checkGuild(): Promise<Result<{ isMember: boolean; inviteUrl: string; licence: { status: LicenceStatus; expiresAt: number | null } }>>;
  /** expiresInDays null = lifetime; expiresAt (unix s) when the service knows it. */
  redeem(key: string, hwid: string): Promise<Result<{ expiresInDays: number | null; expiresAt?: number | null }>>;
  /** Opens (or finds) a licence ticket in Discord; url is the thread. */
  requestLicence(): Promise<Result<{ url: string }>>;
  preflight(onCheck: (check: PreflightCheck) => void, resumeFrom?: CheckId): Promise<Result<void>>;
  download(onProgress: (p: DownloadProgress) => void, signal: AbortSignal): Promise<Result<void>>;
  waitForTarget(signal: AbortSignal): Promise<Result<void>>;
  launch(onSessionEnd: (error: ServiceError) => void): Promise<Result<void>>;
}

/** Every IPC route, named and typed once. Preload and main both derive from this. */
export interface IpcContract {
  'app:get-state': { args: []; result: AppState };
  'app:login': { args: []; result: void };
  'app:open-invite': { args: []; result: void };
  'app:redeem': { args: [key: string]; result: void };
  'app:request-licence': { args: []; result: void };
  'app:preflight-retry': { args: []; result: void };
  'app:launch': { args: []; result: void };
  'app:launch-cancel': { args: []; result: void };
  'app:error-retry': { args: []; result: void };
  'app:error-back': { args: []; result: void };
  'window:minimize': { args: []; result: void };
  'window:close': { args: []; result: void };
  'dev:set-scenario': { args: [scenario: ScenarioName]; result: void };
  'dev:jump': { args: [screen: ScreenName]; result: void };
}

export type IpcChannel = keyof IpcContract;

export const STATE_CHANNEL = 'state:update';

export interface Bridge {
  getState(): Promise<AppState>;
  login(): Promise<void>;
  openInvite(): Promise<void>;
  redeem(key: string): Promise<void>;
  requestLicence(): Promise<void>;
  retryPreflight(): Promise<void>;
  launch(): Promise<void>;
  cancelWait(): Promise<void>;
  retryFromError(): Promise<void>;
  backFromError(): Promise<void>;
  minimize(): Promise<void>;
  close(): Promise<void>;
  setScenario(scenario: ScenarioName): Promise<void>;
  jumpTo(screen: ScreenName): Promise<void>;
  onState(cb: (state: AppState) => void): () => void;
}

declare global {
  interface Window {
    bridge: Bridge;
  }
}
