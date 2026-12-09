import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { exec, spawn } from 'node:child_process';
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
   * Minimum accepted manifest version (semver, e.g. "1.2.0").
   * Rejects signed manifests with an older version to block replay attacks.
   * Defaults to "0.0.0" when omitted.
   */
  minVersion?: string;
  onProgress?: (p: DownloadProgress) => void;
  /** Override the Ed25519 signing key — for tests only. */
  signingKey?: crypto.KeyObject;
  /** Override process-running detection — for tests only. */
  isRunning?: (name: string) => Promise<boolean>;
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

async function defaultIsRunning(name: string): Promise<boolean> {
  return new Promise(resolve => {
    exec(`tasklist /FI "IMAGENAME eq ${name}" /FO CSV /NH`, (error, stdout) => {
      if (error) { resolve(false); return; }
      resolve(stdout.toLowerCase().includes(name.toLowerCase()));
    });
  });
}

async function unlinkRetry(filePath: string): Promise<void> {
  for (let attempt = 0; attempt < UNLINK_RETRIES; attempt++) {
    try { fs.unlinkSync(filePath); return; } catch { /* still locked */ }
    await new Promise<void>(r => setTimeout(r, UNLINK_RETRY_MS));
  }
  try { fs.unlinkSync(filePath); } catch { /* give up — orphan swept at next boot */ }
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

    // Downgrade protection: reject manifests older than minVersion to block replay.
    const min = this.deps.minVersion ?? '0.0.0';
    if (semverCompare(raw.version, min) < 0) {
      return { ok: false, error: mkErr('E_MANIFEST_SIGNATURE') };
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

    let res: Response;
    try {
      res = await this.deps.fetchFn(urlResult.value.url, { signal });
    } catch {
      return { ok: false, error: mkErr('E_TIMEOUT') };
    }
    if (!res.ok || !res.body) return { ok: false, error: mkErr('E_INTERNAL') };

    const startTime = Date.now();
    const chunks: Buffer[] = [];
    let received = 0;

    try {
      const reader = (res.body as ReadableStream<Uint8Array>).getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (signal.aborted) return { ok: false, error: mkErr('E_INTERNAL') };
        chunks.push(Buffer.from(value));
        received += value.byteLength;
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
      return { ok: false, error: mkErr('E_TIMEOUT') };
    }

    const buf = Buffer.concat(chunks);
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
      fs.mkdirSync(runDir, { recursive: true });
      const filename = crypto.randomBytes(8).toString('hex') + '.bin';
      const filePath = path.join(runDir, filename);
      fs.writeFileSync(filePath, buf);
      this.materializedPath = filePath;
      return { ok: true, value: filePath };
    } catch {
      return { ok: false, error: mkErr('E_INTERNAL') };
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
    try {
      const logFd = fs.openSync(this.deps.logPath, 'a');
      const child = spawn(filePath, [], {
        detached: true,
        stdio: ['ignore', logFd, logFd],
        env: {
          ...process.env,
          NEXUS_SESSION: env['NEXUS_SESSION'] ?? this.deps.sessionToken,
          NEXUS_NONCE: env['NEXUS_NONCE'] ?? this.deps.nonce,
          NEXUS_ENDPOINT: env['NEXUS_ENDPOINT'] ?? this.deps.endpoint,
          ...(this.heartbeatPort !== null
            ? { NEXUS_HEARTBEAT_PORT: String(this.heartbeatPort) }
            : {}),
        },
      });
      fs.closeSync(logFd);
      child.unref();
      this.payloadProcess = child;
      return { ok: true, value: undefined };
    } catch {
      return { ok: false, error: mkErr('E_INTERNAL') };
    }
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
   *      - Session invalid       → { ok: false }; cleanup() + E_SESSION_LOST.
   *   3. No /beat within HEARTBEAT_DEAD_MS → cleanup() + E_SESSION_LOST.
   */
  heartbeat(intervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS): Promise<Result<void>> {
    let resolveReady!: () => void;
    this.heartbeatReady = new Promise<void>(r => { resolveReady = r; });

    return new Promise(resolve => {
      let resolved = false;
      const resolveOnce = (v: Result<void>) => {
        if (!resolved) { resolved = true; resolve(v); }
      };

      let deadlineTimer: ReturnType<typeof setTimeout>;
      this.heartbeatAbort = new AbortController();
      const { signal } = this.heartbeatAbort;

      const setDeadline = (ms: number) => {
        clearTimeout(deadlineTimer);
        deadlineTimer = setTimeout(async () => {
          await this.cleanup();
          resolveOnce({ ok: false, error: mkErr('E_SESSION_LOST') });
        }, ms);
      };

      // Beat token issued on /hello, consumed (single-use) on /beat.
      let beatToken: string | null = null;
      let beatTokenExpiry = 0;

      const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
        req.on('end', async () => {

          if (req.method === 'POST' && req.url === '/hello') {
            let parsed: Record<string, unknown> = {};
            try { parsed = JSON.parse(body) as Record<string, unknown>; } catch { /* ignore */ }
            if (parsed['nonce'] !== this.deps.nonce) {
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
            // Validate the beat token the payload received from /hello.
            let parsed: Record<string, unknown> = {};
            try { parsed = JSON.parse(body) as Record<string, unknown>; } catch { /* ignore */ }
            if (!beatToken || parsed['token'] !== beatToken || Date.now() > beatTokenExpiry) {
              res.writeHead(403, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false }));
              return;
            }
            beatToken = null; // single-use

            // Check session validity with the backend on every beat.
            let sessionValid: boolean | null = null;
            try {
              const vr = await this.deps.api.post<{ valid: boolean }>(
                '/session/validate',
                { token: this.deps.sessionToken, hwid: this.deps.hwid },
              );
              sessionValid = vr.ok ? vr.value.valid : false;
            } catch {
              sessionValid = null; // unreachable — grace
            }

            if (sessionValid === null) {
              // Backend unreachable: shorten deadline but don't kill yet.
              setDeadline(HEARTBEAT_GRACE_MS);
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: true }));
            } else if (!sessionValid) {
              // Respond before cleanup so the payload receives the rejection.
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false }));
              await this.cleanup();
              resolveOnce({ ok: false, error: mkErr('E_SESSION_LOST') });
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
          s.close(() => resolveOnce({ ok: true, value: undefined }));
        } else {
          resolveOnce({ ok: true, value: undefined });
        }
      });
    });
  }

  // ── cleanup ───────────────────────────────────────────────────────────────

  async cleanup(): Promise<void> {
    if (this.cleanedUp) return;
    this.cleanedUp = true;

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
