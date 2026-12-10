import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import type { ApiClient, FetchFn } from './api';
import { toServiceError } from './api';
import type { Result, DownloadProgress, ServiceError } from '../types';
import { getPayloadSigningKey } from './keys';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface ManifestResponse {
  version: string;
  file: string;
  sha256: string;
  size: number;
  /** base64-encoded JSON: { serverPublic: string; nonce: string } */
  keyEnvelope: string;
  /** base64 Ed25519 sig over canonicalize({ file, keyEnvelope, sha256, size, version }) */
  signature: string;
}

interface KeyEnvelope {
  serverPublic: string; // base64 32-byte raw X25519 public key
  nonce: string;        // base64 12-byte nonce for ChaCha20-Poly1305
}

export interface PayloadDeps {
  api: ApiClient;
  fetchFn: FetchFn;
  sessionToken: string;
  hwid: string;
  sessionId: string;
  nonce: string;
  endpoint: string;
  logPath: string;
  /**
   * Hard floor for the manifest version (semver, e.g. "1.2.0").
   * The effective floor is max(minVersion, last stored version) so once a
   * higher version is accepted, older ones are permanently rejected even if
   * the caller passes a lower minVersion. Defaults to "0.0.0" when omitted.
   */
  minVersion?: string;
  onProgress?: (p: DownloadProgress) => void;
  /** Override the Ed25519 signing key — for tests only. */
  signingKey?: crypto.KeyObject;
  /** Override process-running detection — for tests only. */
  isRunning?: (name: string) => Promise<boolean>;
  /** Override stored-version persistence — for tests only. */
  getStoredMinVersion?: () => string;
  setStoredMinVersion?: (v: string) => void;
}

// X25519 SubjectPublicKeyInfo DER prefix: SEQUENCE { SEQUENCE { OID 1.3.101.110 } BIT STRING ... }
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

const TARGET_PROCESS = 'DayZ_x64.exe';
const DEFAULT_TARGET_TIMEOUT_MS = 10 * 60 * 1000;
const HEARTBEAT_DEAD_MS = 90_000;
// If /session/validate is unreachable, keep the payload alive for this window before killing.
const HEARTBEAT_GRACE_MS = 30_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;
// Windows: TerminateProcess does not immediately release file handles — retry unlink.
const UNLINK_RETRIES = 20;
const UNLINK_RETRY_MS = 100;
// A download that receives nothing for this long is aborted (instead of hanging forever).
const DOWNLOAD_STALL_MS = 30_000;
// The local heartbeat endpoints take tiny JSON bodies only.
const HEARTBEAT_MAX_BODY = 4096;

// Error codes from /session/validate that mean "backend is temporarily unavailable".
// All other non-ok codes (E_TOKEN_EXPIRED, E_HWID_MISMATCH, E_BANNED, E_LICENCE_*) are fatal.
const SESSION_VALIDATE_GRACE_CODES = new Set([
  'E_TIMEOUT', 'E_RATE_LIMIT', 'E_INTERNAL',
]);

// Fatal codes the launcher shows as they are, so the user learns why the session ended
// (an admin locked the licence, the user left the Discord server, …). Others become E_SESSION_LOST.
const SESSION_END_CODES = new Set([
  'E_LICENCE_REVOKED', 'E_LICENCE_EXPIRED', 'E_HWID_MISMATCH', 'E_GUILD_MISSING', 'E_BANNED', 'E_TOKEN_EXPIRED',
]);

// /session/validate answers 200 for a locked or expired licence; licenceStatus says which.
const LICENCE_END_CODE: Record<string, string> = {
  revoked: 'E_LICENCE_REVOKED',
  expired: 'E_LICENCE_EXPIRED',
  hwid_mismatch: 'E_HWID_MISMATCH',
  none: 'E_LICENCE_REVOKED',
};

/** Same shape as GET /session/validate; only licenceStatus matters for the heartbeat. */
interface ValidateAnswer { licenceStatus?: string }

function mkErr(code: string): ServiceError {
  return toServiceError(code);
}

/** Semver comparison: negative = a < b, 0 = equal, positive = a > b. */
function semverCompare(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Canonical JSON for Ed25519 signing: keys sorted alphabetically.
 * Array replacer in JSON.stringify only *filters* keys, not *reorders* them —
 * Object.entries().sort() makes the order truly deterministic regardless of insertion order.
 */
function canonicalize(obj: Record<string, unknown>): Buffer {
  const sorted = Object.fromEntries(
    Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  return Buffer.from(JSON.stringify(sorted), 'utf8');
}

/** Absolute path of a System32 tool, so a planted tasklist.exe in the working folder or PATH is never run. */
export function system32(exe: string): string {
  const root = process.env['SystemRoot'] ?? process.env['windir'] ?? 'C:\\Windows';
  return path.join(root, 'System32', exe);
}

async function defaultIsRunning(name: string): Promise<boolean> {
  return new Promise(resolve => {
    // execFile, no shell: the image name is passed as one argument and never parsed by cmd.exe.
    execFile(system32('tasklist.exe'), ['/FI', `IMAGENAME eq ${name}`, '/FO', 'CSV', '/NH'],
      { windowsHide: true, timeout: 5000 }, (error, stdout) => {
        if (error) { resolve(false); return; }
        // A matching row starts with the quoted image name; the "no tasks" notice does not.
        resolve(stdout.split(/\r?\n/).some(l => l.toLowerCase().startsWith(`"${name.toLowerCase()}"`)));
      });
  });
}

/** Constant-time comparison of a received value with a secret (nonce, beat token). */
function secretEquals(received: unknown, secret: string): boolean {
  if (typeof received !== 'string') return false;
  const a = Buffer.from(received, 'utf8');
  const b = Buffer.from(secret, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Environment of the payload: only what a Windows program needs to run, plus the NEXUS_ values.
 * Nothing else from the launcher's environment (tokens, keys, NODE_OPTIONS, ELECTRON_*) is passed on.
 */
const PAYLOAD_ENV_KEYS = [
  'SystemRoot', 'windir', 'SystemDrive', 'TEMP', 'TMP', 'PATH', 'PATHEXT', 'COMSPEC',
  'LOCALAPPDATA', 'APPDATA', 'USERPROFILE', 'PROGRAMDATA', 'ProgramFiles', 'ProgramFiles(x86)',
  'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'OS',
];

export function payloadEnv(base: NodeJS.ProcessEnv, nexus: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  const lower = new Map(Object.keys(base).map(k => [k.toLowerCase(), k]));
  for (const k of PAYLOAD_ENV_KEYS) {
    const real = lower.get(k.toLowerCase());
    const v = real !== undefined ? base[real] : undefined;
    if (v !== undefined) out[k] = v;
  }
  return { ...out, ...nexus };
}

/** Maps a file-system error to the code the user can act on. */
function fsErrorCode(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOSPC' || code === 'EDQUOT' ? 'E_DISK_SPACE' : 'E_INTERNAL';
}

async function unlinkRetry(filePath: string): Promise<void> {
  for (let attempt = 0; attempt < UNLINK_RETRIES; attempt++) {
    try { fs.unlinkSync(filePath); return; } catch { /* still locked */ }
    await new Promise<void>(r => setTimeout(r, UNLINK_RETRY_MS));
  }
  try { fs.unlinkSync(filePath); } catch { /* give up */ }
}

/**
 * Removes all run/* directories that do not belong to the current session.
 * Call once at launcher startup to sweep decrypted payloads from crashed sessions.
 * @param currentSessionId — if provided, this session's directory is preserved.
 */
export function sweepOrphanRunDirs(currentSessionId?: string): void {
  try {
    const nexusBase = path.join(
      process.env['LOCALAPPDATA'] ?? process.env['TEMP'] ?? 'C:\\Temp',
      'Nexus',
    );
    const runBase = path.join(nexusBase, 'run');
    if (!fs.existsSync(runBase)) return;
    for (const entry of fs.readdirSync(runBase, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name === currentSessionId) continue;
      try { fs.rmSync(path.join(runBase, entry.name), { recursive: true, force: true }); } catch { /* skip */ }
    }
  } catch { /* non-fatal */ }
}

// ── PayloadManager ────────────────────────────────────────────────────────────

export class PayloadManager {
  private readonly keypair: { publicKey: crypto.KeyObject; privateKey: crypto.KeyObject };
  private manifest: ManifestResponse | null = null;
  private materializedPath: string | null = null;
  private payloadProcess: ChildProcess | null = null;
  private heartbeatServer: http.Server | null = null;
  private heartbeatAbort: AbortController | null = null;
  private heartbeatPort: number | null = null;
  private cleanedUp = false;

  /**
   * Resolves when the heartbeat server is listening and heartbeatPort is set.
   * Null until heartbeat() is called; await this before calling launch().
   *
   * Usage:
   *   const done = manager.heartbeat();
   *   await manager.heartbeatReady;    // port is now guaranteed set
   *   await manager.launch(filePath, env);
   *   const result = await done;
   */
  heartbeatReady: Promise<void> | null = null;

  constructor(private readonly deps: PayloadDeps) {
    this.keypair = crypto.generateKeyPairSync('x25519');
  }

  /** Raw 32-byte X25519 public key to pass to the Worker so it can encrypt the key envelope. */
  getPublicKeyBuffer(): Buffer {
    const spki = this.keypair.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
    return spki.slice(X25519_SPKI_PREFIX.length);
  }

  /** Port the heartbeat server is listening on; null until heartbeatReady resolves. */
  getHeartbeatPort(): number | null {
    return this.heartbeatPort;
  }

  // ── Version-floor persistence ─────────────────────────────────────────────

  private minVersionPath(): string {
    return path.join(
      process.env['LOCALAPPDATA'] ?? process.env['TEMP'] ?? 'C:\\Temp',
      'Nexus', 'minver.txt',
    );
  }

  private getStoredMinVersion(): string {
    if (this.deps.getStoredMinVersion) return this.deps.getStoredMinVersion();
    try {
      const v = fs.readFileSync(this.minVersionPath(), 'utf8').trim();
      return /^\d+\.\d+\.\d+$/.test(v) ? v : '0.0.0';
    } catch { return '0.0.0'; }
  }

  private setStoredMinVersion(v: string): void {
    if (this.deps.setStoredMinVersion) { this.deps.setStoredMinVersion(v); return; }
    try {
      const p = this.minVersionPath();
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, v, 'utf8');
    } catch { /* non-fatal */ }
  }

  // ── fetchManifest ─────────────────────────────────────────────────────────

  async fetchManifest(): Promise<Result<ManifestResponse>> {
    const pubKey = this.getPublicKeyBuffer().toString('base64url');
    const r = await this.deps.api.get<Record<string, unknown>>(
      `/payload/manifest?pubkey=${encodeURIComponent(pubKey)}`,
      { token: this.deps.sessionToken, hwid: this.deps.hwid },
    );
    if (!r.ok) return r as Result<ManifestResponse>;

    const raw = r.value as unknown as ManifestResponse;

    // Verify Ed25519 signature BEFORE trusting any manifest field.
    // Everything — Buffer.from, getPayloadSigningKey, crypto.verify — is inside try so
    // a malformed 200 response always produces E_MANIFEST_SIGNATURE, never an uncaught throw.
    let valid = false;
    try {
      const { version, file, sha256, size, keyEnvelope, signature } = raw;
      const signedBytes = canonicalize({ file, keyEnvelope, sha256, size, version });
      const sigBytes = Buffer.from(signature, 'base64');
      const signingKey = this.deps.signingKey ?? getPayloadSigningKey();
      valid = crypto.verify(null, signedBytes, signingKey, sigBytes);
    } catch {
      valid = false;
    }

    if (!valid) return { ok: false, error: mkErr('E_MANIFEST_SIGNATURE') };

    // Downgrade protection: effective floor is max(configured, stored).
    // Once a higher version is accepted, older ones are permanently rejected — this
    // prevents replay of a known-vulnerable manifest even with a valid signature.
    const configuredMin = this.deps.minVersion ?? '0.0.0';
    const storedMin = this.getStoredMinVersion();
    const effectiveMin = semverCompare(configuredMin, storedMin) >= 0 ? configuredMin : storedMin;

    if (semverCompare(raw.version, effectiveMin) < 0) {
      return { ok: false, error: mkErr('E_PAYLOAD_VERSION') };
    }

    this.manifest = raw;
    return { ok: true, value: raw };
  }

  // ── download ──────────────────────────────────────────────────────────────

  async download(signal: AbortSignal): Promise<Result<Buffer>> {
    if (!this.manifest) return { ok: false, error: mkErr('E_INTERNAL') };
    const { size, sha256 } = this.manifest;

    const urlResult = await this.deps.api.post<{ url: string; expiresAt: number }>(
      '/payload/download-url',
      { token: this.deps.sessionToken, hwid: this.deps.hwid },
    );
    if (!urlResult.ok) return urlResult as Result<Buffer>;

    // Our own controller: aborted by the caller's signal or by the stall watchdog.
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    const armStall = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => ctl.abort(), DOWNLOAD_STALL_MS);
    };
    const done = () => { clearTimeout(stallTimer); signal.removeEventListener('abort', onAbort); };

    let res: Response;
    try {
      armStall();
      res = await this.deps.fetchFn(urlResult.value.url, { signal: ctl.signal });
    } catch {
      done();
      return { ok: false, error: mkErr('E_TIMEOUT') };
    }
    if (!res.ok || !res.body) { done(); return { ok: false, error: mkErr('E_INTERNAL') }; }
    // A declared length other than the signed size is refused before reading anything.
    const declared = res.headers.get('content-length');
    if (declared !== null && Number(declared) !== size) { done(); return { ok: false, error: mkErr('E_PAYLOAD_SIZE') }; }

    const startTime = Date.now();
    const chunks: Buffer[] = [];
    let received = 0;

    try {
      const reader = (res.body as ReadableStream<Uint8Array>).getReader();
      for (;;) {
        armStall();
        const { done: end, value } = await reader.read();
        if (end) break;
        if (signal.aborted) { done(); return { ok: false, error: mkErr('E_INTERNAL') }; }
        received += value.byteLength;
        // Never buffer more than the signed size: a hostile or broken server cannot fill memory.
        if (received > size) { done(); ctl.abort(); return { ok: false, error: mkErr('E_PAYLOAD_SIZE') }; }
        chunks.push(Buffer.from(value));
        const elapsed = (Date.now() - startTime) / 1000;
        this.deps.onProgress?.({
          receivedBytes: received,
          totalBytes: size,
          bytesPerSecond: elapsed > 0 ? received / elapsed : 0,
          checksum: 'pending',
          checksumValue: '',
        });
      }
    } catch {
      done();
      // Stalled, cancelled or a broken stream: all reported as a timeout, as before.
      return { ok: false, error: mkErr('E_TIMEOUT') };
    }
    done();

    const buf = Buffer.concat(chunks, received);
    if (buf.length !== size) return { ok: false, error: mkErr('E_PAYLOAD_SIZE') };

    // sha256 is the only file-integrity anchor after decryption strips the AEAD tag.
    const actual = crypto.createHash('sha256').update(buf).digest('hex');
    if (actual !== sha256) return { ok: false, error: mkErr('E_CHECKSUM') };

    return { ok: true, value: buf };
  }

  // ── decrypt ───────────────────────────────────────────────────────────────

  async decrypt(buf: Buffer, envelope: KeyEnvelope): Promise<Result<Buffer>> {
    try {
      const serverPubRaw = Buffer.from(envelope.serverPublic, 'base64');
      const nonce = Buffer.from(envelope.nonce, 'base64');

      const serverPublicKey = crypto.createPublicKey({
        key: Buffer.concat([X25519_SPKI_PREFIX, serverPubRaw]),
        format: 'der',
        type: 'spki',
      });

      const sharedSecret = crypto.diffieHellman({
        privateKey: this.keypair.privateKey,
        publicKey: serverPublicKey,
      });

      const symKey = Buffer.from(
        crypto.hkdfSync('sha256', sharedSecret, Buffer.alloc(0), Buffer.from('payload-key'), 32),
      );

      const authTag = buf.slice(buf.length - 16);
      const ciphertext = buf.slice(0, buf.length - 16);
      const decipher = crypto.createDecipheriv('chacha20-poly1305', symKey, nonce, {
        authTagLength: 16,
      } as crypto.CipherGCMOptions) as crypto.DecipherGCM;
      decipher.setAuthTag(authTag);
      const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return { ok: true, value: plain };
    } catch {
      return { ok: false, error: mkErr('E_INTERNAL') };
    }
  }

  // ── materialize ───────────────────────────────────────────────────────────

  async materialize(buf: Buffer): Promise<Result<string>> {
    try {
      const nexusBase = path.join(
        process.env['LOCALAPPDATA'] ?? process.env['TEMP'] ?? 'C:\\Temp',
        'Nexus',
      );
      const runDir = path.join(nexusBase, 'run', this.deps.sessionId);
      fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
      const filename = crypto.randomBytes(8).toString('hex') + '.bin';
      const filePath = path.join(runDir, filename);
      // Written to a temporary name first and renamed when complete, so a full disk or a crash
      // never leaves a truncated file under the final name. 'wx': never follow or reuse a file
      // someone placed there.
      const tmpPath = `${filePath}.part`;
      try {
        fs.writeFileSync(tmpPath, buf, { flag: 'wx', mode: 0o600 });
        fs.renameSync(tmpPath, filePath);
      } catch (err) {
        try { fs.unlinkSync(tmpPath); } catch { /* not written */ }
        return { ok: false, error: mkErr(fsErrorCode(err)) };
      }
      this.materializedPath = filePath;
      // Ratchet after the payload is on disk — a failed download cannot lock out the previous version.
      if (this.manifest) {
        const stored = this.getStoredMinVersion();
        if (semverCompare(this.manifest.version, stored) > 0) this.setStoredMinVersion(this.manifest.version);
      }
      return { ok: true, value: filePath };
    } catch (err) {
      return { ok: false, error: mkErr(fsErrorCode(err)) };
    }
  }

  // ── waitForTarget ─────────────────────────────────────────────────────────

  /**
   * Polls until TARGET_PROCESS is running or the deadline expires.
   * On timeout, cleanup() is called — this instance must not be reused afterwards.
   * @param signal - Abort to cancel early (also triggers timeout path and cleanup).
   */
  async waitForTarget(timeoutMs = DEFAULT_TARGET_TIMEOUT_MS, signal?: AbortSignal): Promise<Result<void>> {
    const isRunning = this.deps.isRunning ?? defaultIsRunning;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (signal?.aborted) break;
      if (await isRunning(TARGET_PROCESS)) return { ok: true, value: undefined };
      await new Promise<void>(r => setTimeout(r, 1000));
    }
    await this.cleanup();
    return { ok: false, error: mkErr('E_TARGET_TIMEOUT') };
  }

  // ── launch ────────────────────────────────────────────────────────────────

  async launch(filePath: string, env: Record<string, string>): Promise<Result<void>> {
    // If heartbeat() was called but hasn't completed listen() yet, wait for the port.
    // This makes it impossible to call launch() before the heartbeat port is set.
    if (this.heartbeatPort === null && this.heartbeatReady !== null) {
      await this.heartbeatReady;
    }
    let logFd: number | null = null;
    try {
      fs.mkdirSync(path.dirname(this.deps.logPath), { recursive: true });
      logFd = fs.openSync(this.deps.logPath, 'a');
      const child = spawn(filePath, [], {
        detached: true,
        windowsHide: true,
        stdio: ['ignore', logFd, logFd],
        env: payloadEnv(process.env, {
          NEXUS_SESSION: env['NEXUS_SESSION'] ?? this.deps.sessionToken,
          NEXUS_NONCE: env['NEXUS_NONCE'] ?? this.deps.nonce,
          NEXUS_ENDPOINT: env['NEXUS_ENDPOINT'] ?? this.deps.endpoint,
          ...(this.heartbeatPort !== null
            ? { NEXUS_HEARTBEAT_PORT: String(this.heartbeatPort) }
            : {}),
        }),
      });
      // A start failure (missing file, blocked by policy, …) arrives as an 'error' event, not a
      // throw. Without a listener it would crash the launcher; here it fails the launch instead.
      const started = await new Promise<boolean>(resolve => {
        child.once('spawn', () => resolve(true));
        child.once('error', () => resolve(false));
      });
      fs.closeSync(logFd);
      logFd = null;
      if (!started) return { ok: false, error: mkErr('E_INTERNAL') };
      child.on('error', () => { /* later errors (kill on a dead process): ignored */ });
      child.once('exit', code => {
        this.payloadProcess = null;
        this.onPayloadExit?.(code);
      });
      child.unref();
      this.payloadProcess = child;
      return { ok: true, value: undefined };
    } catch (err) {
      if (logFd !== null) { try { fs.closeSync(logFd); } catch { /* closed */ } }
      return { ok: false, error: mkErr(fsErrorCode(err)) };
    }
  }

  /** Set by heartbeat(): ends the session as soon as the payload process exits. */
  private onPayloadExit: ((code: number | null) => void) | null = null;
  /** Set by heartbeat(): restarts the missing-beat deadline. */
  private restartDeadline: (() => void) | null = null;

  /**
   * After sleep or hibernation the payload had no chance to beat; give it a full window
   * instead of ending the session for beats that could not be sent.
   */
  resumeFromSleep(): void {
    this.restartDeadline?.();
  }

  // ── heartbeat ─────────────────────────────────────────────────────────────

  /**
   * Starts the heartbeat listener and returns a Promise<Result<void>> that resolves
   * when the session ends (revoked, unreachable timeout, or aborted via cleanup).
   *
   * Race-free usage:
   *   const done = manager.heartbeat();
   *   await manager.heartbeatReady;   // port is set now — safe to call launch()
   *   await manager.launch(filePath, env);
   *   const result = await done;      // wait for session end
   *
   * Heartbeat protocol (payload → loader):
   *   1. POST /hello { nonce }   → { token, expiresAt }   nonce check; issues beat token
   *   2. POST /beat  { token }   → loader validates token, then calls /session/validate.
   *      - Backend ok            → { ok: true };  deadline reset to HEARTBEAT_DEAD_MS.
   *      - Backend unreachable   → { ok: true };  deadline shortened to HEARTBEAT_GRACE_MS.
   *        (unreachable = network throw OR ok:false with a retryable code like E_INTERNAL)
   *      - Session invalid       → { ok: false }; cleanup() + E_SESSION_LOST.
   *        (invalid = ok:false with a fatal code like E_TOKEN_EXPIRED, E_BANNED, E_LICENCE_*)
   *   3. No /beat within HEARTBEAT_DEAD_MS → cleanup() + E_SESSION_LOST.
   *
   * Fix for response-before-cleanup race:
   *   abortReason captures WHY we are aborting. The abort-signal handler always calls
   *   resolveOnce(abortReason) — so the heartbeat promise resolves with the right result
   *   regardless of which code path triggered cleanup().
   *   In the invalid-session path, res.end() is awaited BEFORE cleanup() so the rejection
   *   is fully transmitted before closeAllConnections() can destroy the socket.
   */
  heartbeat(intervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS): Promise<Result<void>> {
    let resolveReady!: () => void;
    this.heartbeatReady = new Promise<void>(r => { resolveReady = r; });

    return new Promise(resolve => {
      let resolved = false;
      const resolveOnce = (v: Result<void>) => {
        if (!resolved) { resolved = true; resolve(v); }
      };

      // Set before calling cleanup() so the abort-signal handler picks up the right reason.
      let abortReason: Result<void> = { ok: true, value: undefined };

      let deadlineTimer: ReturnType<typeof setTimeout>;
      this.heartbeatAbort = new AbortController();
      const { signal } = this.heartbeatAbort;

      const setDeadline = (ms: number) => {
        clearTimeout(deadlineTimer);
        deadlineTimer = setTimeout(async () => {
          abortReason = { ok: false, error: mkErr('E_SESSION_LOST') };
          await this.cleanup();
        }, ms);
      };

      this.restartDeadline = () => setDeadline(HEARTBEAT_DEAD_MS);

      // The payload exited: a clean exit ends the session quietly, a crash reports it at once
      // (instead of waiting HEARTBEAT_DEAD_MS for missing beats).
      this.onPayloadExit = code => {
        if (code !== 0) abortReason = { ok: false, error: mkErr('E_SESSION_LOST') };
        void this.cleanup();
      };

      // Beat token issued on /hello, consumed (single-use) on /beat.
      let beatToken: string | null = null;
      let beatTokenExpiry = 0;

      const server = http.createServer((req, res) => {
        // Only local programs that address us by our exact loopback address. A web page that
        // points a hostname at 127.0.0.1 (DNS rebinding) sends another Host and an Origin.
        if (req.headers.host !== `127.0.0.1:${this.heartbeatPort}` || req.headers.origin !== undefined) {
          res.writeHead(403).end();
          req.resume();
          return;
        }
        let body = '';
        let size = 0;
        req.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > HEARTBEAT_MAX_BODY) { res.writeHead(413).end(); req.destroy(); return; }
          body += chunk.toString();
        });
        req.on('end', async () => {
          if (size > HEARTBEAT_MAX_BODY) return;

          if (req.method === 'POST' && req.url === '/hello') {
            let parsed: Record<string, unknown> = {};
            try { parsed = JSON.parse(body) as Record<string, unknown>; } catch { /* ignore */ }
            if (!secretEquals(parsed['nonce'], this.deps.nonce)) {
              res.writeHead(403, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false }));
              return;
            }
            beatToken = crypto.randomBytes(16).toString('hex');
            beatTokenExpiry = Date.now() + intervalMs * 4;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ token: beatToken, expiresAt: beatTokenExpiry }));
            setDeadline(HEARTBEAT_DEAD_MS);

          } else if (req.method === 'POST' && req.url === '/beat') {
            let parsed: Record<string, unknown> = {};
            try { parsed = JSON.parse(body) as Record<string, unknown>; } catch { /* ignore */ }
            if (!beatToken || !secretEquals(parsed['token'], beatToken) || Date.now() > beatTokenExpiry) {
              res.writeHead(403, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false }));
              return;
            }
            beatToken = null; // single-use

            // Classify the GET /session/validate response (the Worker serves only GET there):
            //   null  → backend unreachable (network throw or retryable error code) → grace
            //   false → session or licence is dead (fatal code, or licence not active) → kill
            //   true  → session and licence are active → reset deadline
            let sessionValid: boolean | null = null;
            let endCode = 'E_SESSION_LOST';
            try {
              const vr = await this.deps.api.get<ValidateAnswer>(
                '/session/validate',
                { token: this.deps.sessionToken, hwid: this.deps.hwid },
              );
              if (vr.ok) {
                // An admin lock (/license revoke) or the runtime ending shows up here, not as an error.
                const status = vr.value.licenceStatus;
                sessionValid = status === undefined || status === 'active';
                if (!sessionValid) endCode = LICENCE_END_CODE[status ?? ''] ?? 'E_SESSION_LOST';
              } else if (SESSION_VALIDATE_GRACE_CODES.has(vr.error.code)) {
                sessionValid = null; // transient (500, 429, timeout) — grace
              } else {
                sessionValid = false; // fatal (expired, banned, left the server, …) — kill
                if (SESSION_END_CODES.has(vr.error.code)) endCode = vr.error.code;
              }
            } catch {
              sessionValid = null; // network unreachable — grace
            }

            if (sessionValid === null) {
              setDeadline(HEARTBEAT_GRACE_MS);
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: true }));
            } else if (!sessionValid) {
              abortReason = { ok: false, error: mkErr(endCode) };
              // Await the response flush so the payload receives the rejection
              // before closeAllConnections() (called inside the abort handler) can destroy the socket.
              await new Promise<void>(r => {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false }), r);
              });
              await this.cleanup();
            } else {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: true }));
              setDeadline(HEARTBEAT_DEAD_MS);
            }

          } else {
            res.writeHead(404).end();
          }
        });
      });

      this.heartbeatServer = server;

      server.on('error', async () => {
        abortReason = { ok: false, error: mkErr('E_INTERNAL') };
        resolveReady(); // unblock launch() so it can observe the abort
        await this.cleanup();
      });

      server.listen(0, '127.0.0.1', () => {
        this.heartbeatPort = (server.address() as { port: number }).port;
        setDeadline(HEARTBEAT_DEAD_MS);
        resolveReady(); // unlock launch()
      });

      signal.addEventListener('abort', () => {
        clearTimeout(deadlineTimer);
        const s = this.heartbeatServer;
        this.heartbeatServer = null;
        if (s) {
          s.closeAllConnections?.();
          s.close(() => resolveOnce(abortReason));
        } else {
          resolveOnce(abortReason);
        }
      });
    });
  }

  // ── cleanup ───────────────────────────────────────────────────────────────

  async cleanup(): Promise<void> {
    if (this.cleanedUp) return;
    this.cleanedUp = true;
    this.onPayloadExit = null;
    this.restartDeadline = null;

    if (this.payloadProcess) {
      try { this.payloadProcess.kill(); } catch { /* already dead */ }
      this.payloadProcess = null;
    }

    if (this.materializedPath) {
      const p = this.materializedPath;
      this.materializedPath = null;
      await unlinkRetry(p);
    }

    try {
      await this.deps.api.post('/session/revoke', {
        token: this.deps.sessionToken,
        hwid: this.deps.hwid,
      });
    } catch { /* best effort */ }

    if (this.heartbeatAbort) {
      this.heartbeatAbort.abort();
      this.heartbeatAbort = null;
    }
  }
}
