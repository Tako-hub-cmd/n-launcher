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

/** Remove build subdirectories that no longer match the current build ID. */
export function cleanOrphanedBuilds(currentBuildId: string | null): void {
  // If we don't know the current build yet, don't delete anything.
  if (currentBuildId === null) return;
  try {
    if (!fs.existsSync(BUILDS_DIR)) return;
    for (const entry of fs.readdirSync(BUILDS_DIR)) {
      if (entry !== currentBuildId) {
        fs.rmSync(path.join(BUILDS_DIR, entry), { recursive: true, force: true });
      }
    }
  } catch {
    // best effort — never block startup on cleanup failure
  }
}
