// Generic system check: the first row of the preflight ("Plattform"). Checks what the launcher
// itself needs: a supported Windows, enough free space and write access in %LOCALAPPDATA%\Nexus,
// and a system clock close to the server's (licence end dates are shown from it).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Result } from '../types';
import { lookupError } from './errors';

export const MIN_FREE_BYTES = 500 * 1024 * 1024;
/** Windows 10 is NT 10.0 with build 10240 or newer (Windows 11 reports 10.0 too). */
const MIN_WINDOWS_BUILD = 10240;
const CLOCK_SKEW_WARN_S = 5 * 60;

export interface SystemFacts {
  platform: string;
  arch: string;
  release: string;
  /** Free bytes for the current user on the drive of dataDir; null when unknown. */
  freeBytes: number | null;
  /** null = writable; otherwise the error code from the write test. */
  writeError: string | null;
  /** Local clock minus server clock, seconds; null when the server time is unknown. */
  clockSkewS: number | null;
}

export interface SystemCheckDeps {
  dataDir: string;
  /** Server time in ms (Date header of the Worker), or null when unreachable. */
  serverTimeMs: () => Promise<number | null>;
  now?: () => number;
}

export function nexusDataDir(): string {
  return path.join(process.env['LOCALAPPDATA'] ?? process.env['TEMP'] ?? os.tmpdir(), 'Nexus');
}

/** Reads the facts; never throws. */
export async function gatherFacts(deps: SystemCheckDeps): Promise<SystemFacts> {
  let freeBytes: number | null = null;
  let writeError: string | null = null;
  try {
    fs.mkdirSync(deps.dataDir, { recursive: true });
    const probe = path.join(deps.dataDir, `.write-test-${crypto.randomBytes(4).toString('hex')}`);
    fs.writeFileSync(probe, 'ok', { flag: 'wx' });
    fs.unlinkSync(probe);
  } catch (err) {
    writeError = (err as NodeJS.ErrnoException).code ?? 'EUNKNOWN';
  }
  try {
    const s = fs.statfsSync(deps.dataDir);
    freeBytes = Number(s.bavail) * Number(s.bsize);
  } catch { /* unknown */ }

  let clockSkewS: number | null = null;
  try {
    const server = await deps.serverTimeMs();
    if (server !== null) clockSkewS = Math.round(((deps.now ?? Date.now)() - server) / 1000);
  } catch { /* offline: no clock check */ }

  return { platform: process.platform, arch: process.arch, release: os.release(), freeBytes, writeError, clockSkewS };
}

function windowsBuild(release: string): number | null {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(release);
  if (!m) return null;
  return Number(m[1]) >= 10 ? Number(m[3]) : 0;
}

function mb(bytes: number): string {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1).replace('.', ',')} GB` : `${Math.floor(bytes / 1024 ** 2)} MB`;
}

const err = (code: string, message?: string): Result<string> =>
  ({ ok: false, error: { code, message: message ?? lookupError(code).message } });

/** Pure evaluation: the detail line on success, or the error with a message for the user. */
export function evaluate(f: SystemFacts): Result<string> {
  if (f.platform !== 'win32') return err('E_PLATFORM');
  if (f.arch !== 'x64') return err('E_PLATFORM', 'Nur 64-Bit-Windows (x64) wird unterstützt.');
  const build = windowsBuild(f.release);
  if (build !== null && build < MIN_WINDOWS_BUILD) return err('E_PLATFORM', 'Windows 10 oder neuer wird benötigt.');

  if (f.writeError === 'ENOSPC' || f.writeError === 'EDQUOT') return err('E_DISK_SPACE');
  if (f.writeError !== null) {
    return err('E_INTERNAL', `Kein Schreibzugriff auf den Nexus-Ordner (${f.writeError}). Prüfe Virenschutz und Ordnerrechte.`);
  }
  if (f.freeBytes !== null && f.freeBytes < MIN_FREE_BYTES) {
    return err('E_DISK_SPACE', `Nur ${mb(f.freeBytes)} frei, mindestens ${mb(MIN_FREE_BYTES)} werden gebraucht.`);
  }

  const parts = [`Windows ${build !== null && build >= 22000 ? '11' : '10'} x64${build !== null ? `, Build ${build}` : ''}`];
  if (f.freeBytes !== null) parts.push(`${mb(f.freeBytes)} frei`);
  // A wrong clock is only a hint: the server decides about sessions and licences.
  if (f.clockSkewS !== null && Math.abs(f.clockSkewS) > CLOCK_SKEW_WARN_S) {
    parts.push(`Systemuhr weicht ${Math.round(Math.abs(f.clockSkewS) / 60)} Min. ab`);
  }
  return { ok: true, value: parts.join(' · ') };
}

export async function checkSystem(deps: SystemCheckDeps): Promise<Result<string>> {
  return evaluate(await gatherFacts(deps));
}
