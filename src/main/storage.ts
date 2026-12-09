import { app, safeStorage } from 'electron';
import path from 'node:path';
import fs from 'node:fs';

const DATA_DIR = app.getPath('userData');

/*
 * What lives in DATA_DIR:
 *   rt.bin          — safeStorage-encrypted refresh token (auto-cleared on decryption failure)
 *   settings.json   — window position and last known build ID
 *   builds/<id>/    — cached payload build artifacts; orphans cleaned on startup
 *   logs/           — rotating launcher logs (5 MB × 3 files)
 *
 * What is NEVER persisted:
 *   access token    — in-memory only, never written to disk
 *   license key     — not stored; server validates on every session
 *   HWID hash       — computed fresh each session, cached in process memory only
 */

const TOKEN_PATH = path.join(DATA_DIR, 'rt.bin');
const SETTINGS_PATH = path.join(DATA_DIR, 'settings.json');
export const BUILDS_DIR = path.join(DATA_DIR, 'builds');
// Firmware backups go to %LOCALAPPDATA%\Nexus\ so they survive ASAR updates (read-only inside ASAR).
export const FIRMWARE_BACKUP_DIR = path.join(
  process.env['LOCALAPPDATA'] ?? DATA_DIR,
  'Nexus',
);

export interface Settings {
  windowX?: number;
  windowY?: number;
  lastBuild?: string;
}

// ── Refresh token ─────────────────────────────────────────────────────────────

export function storeRefreshToken(token: string): void {
  if (!safeStorage.isEncryptionAvailable()) return;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(TOKEN_PATH, safeStorage.encryptString(token));
  } catch {
    // best effort
  }
}

export function loadRefreshToken(): string | null {
  if (!safeStorage.isEncryptionAvailable()) return null;
  try {
    const enc = fs.readFileSync(TOKEN_PATH);
    return safeStorage.decryptString(enc);
  } catch {
    // Decryption failed — different Windows user/profile or corrupted file.
    // Discard the token so the user gets a clean re-login instead of a crash loop.
    clearRefreshToken();
    return null;
  }
}

export function clearRefreshToken(): void {
  try { fs.unlinkSync(TOKEN_PATH); } catch { /* already gone */ }
}

// ── Settings ──────────────────────────────────────────────────────────────────

export function loadSettings(): Settings {
  try {
    return JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8')) as Settings;
  } catch {
    return {};
  }
}

export function saveSettings(s: Settings): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(SETTINGS_PATH, JSON.stringify(s, null, 2), 'utf8');
  } catch {
    // best effort
  }
}

// ── Build artifact cleanup ────────────────────────────────────────────────────

/** Remove build subdirectories that are neither the current build ID nor the newest one on disk.
 *
 * We keep the newest directory unconditionally because a freshly downloaded build may not yet
 * be reflected in lastBuild (settings.json is written by the service after the download, so
 * at startup lastBuild still names the previous build while the new one already sits on disk).
 * Deleting by ID alone would remove it on every startup, causing an endless re-download loop.
 */
export function cleanOrphanedBuilds(currentBuildId: string | null): void {
  if (currentBuildId === null) return;
  try {
    if (!fs.existsSync(BUILDS_DIR)) return;
    const entries = fs.readdirSync(BUILDS_DIR);

    let newestEntry: string | null = null;
    let newestMtime = 0;
    for (const entry of entries) {
      try {
        const mtime = fs.statSync(path.join(BUILDS_DIR, entry)).mtimeMs;
        if (mtime > newestMtime) { newestMtime = mtime; newestEntry = entry; }
      } catch { /* skip unreadable entries */ }
    }

    for (const entry of entries) {
      if (entry !== currentBuildId && entry !== newestEntry) {
        fs.rmSync(path.join(BUILDS_DIR, entry), { recursive: true, force: true });
      }
    }
  } catch {
    // best effort — never block startup on cleanup failure
  }
}
