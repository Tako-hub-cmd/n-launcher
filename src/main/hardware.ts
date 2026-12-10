import { app } from 'electron';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import path from 'node:path';
import type { Result } from '../types';

const execFileAsync = promisify(execFile);
const SALT = 'nexus-hwid-v1';

// Absolute path: a powershell.exe planted in the working folder or earlier in PATH is never run.
function powershellPath(): string {
  const root = process.env['SystemRoot'] ?? process.env['windir'] ?? 'C:\\Windows';
  return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

export interface HwidResult {
  hash: string;
  display: string;
}

function makeDisplay(hash: string): string {
  return `${hash.slice(0, 4).toUpperCase()}…${hash.slice(-4).toUpperCase()}`;
}

// query and field are constants of this file; execFile passes the script as one argument, no shell.
async function wmi(query: string, field: string): Promise<string> {
  const script = `(Get-WmiObject -Query '${query}').${field} -replace '\\s','' | Out-String`;
  const { stdout } = await execFileAsync(
    powershellPath(),
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { timeout: 5000, windowsHide: true },
  );
  return stdout.trim();
}

// Cached once per process lifetime — WMI costs 100-300 ms, no need to repeat.
let hwidCache: Result<HwidResult> | null = null;

export async function computeHwid(): Promise<Result<HwidResult>> {
  if (hwidCache) return hwidCache;

  if (!app.isPackaged) {
    const hash = crypto.createHash('sha256').update(`dev-machine:${SALT}`).digest('hex');
    hwidCache = { ok: true, value: { hash, display: makeDisplay(hash) } };
    return hwidCache;
  }

  try {
    const [board, cpu, vol] = await Promise.all([
      wmi('SELECT SerialNumber FROM Win32_BaseBoard', 'SerialNumber'),
      wmi('SELECT ProcessorId FROM Win32_Processor', 'ProcessorId'),
      wmi('SELECT VolumeSerialNumber FROM Win32_Volume WHERE SystemVolume = True', 'VolumeSerialNumber'),
    ]);

    if (!board || !cpu || !vol) {
      return { ok: false, error: { code: 'E_HWID_MISMATCH', message: 'Hardware-IDs konnten nicht vollständig gelesen werden.' } };
    }

    const raw = `${board}:${cpu}:${vol}:${SALT}`;
    const hash = crypto.createHash('sha256').update(raw).digest('hex');
    hwidCache = { ok: true, value: { hash, display: makeDisplay(hash) } };
    return hwidCache;
  } catch {
    // Do not cache failures — transient errors (e.g. WMI timeout) should retry next call.
    return { ok: false, error: { code: 'E_HWID_MISMATCH', message: 'Hardware-Kennung konnte nicht ermittelt werden.' } };
  }
}
