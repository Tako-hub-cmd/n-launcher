import { app } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import type { Result } from '../types';
import { log } from './logger';

interface IntegrityManifest {
  generated: string;
  algorithm: string;
  files: Record<string, string>;
}

function sha256File(p: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

export function checkIntegrity(): Result<void> {
  if (!app.isPackaged) {
    // Dev mode: no manifest to check. Log so the bypass is auditable.
    log('warn', '[startup] Integritätsprüfung übersprungen — Entwicklungsmodus');
    return { ok: true, value: undefined };
  }

  // In a packaged app, app.getAppPath() resolves inside the ASAR where
  // gen-integrity.mjs wrote integrity.json.
  const appDir = app.getAppPath();
  const manifestPath = path.join(appDir, 'integrity.json');

  let manifest: IntegrityManifest;
  try {
    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as IntegrityManifest;
    if (!raw.files || typeof raw.files !== 'object') throw new Error('Ungültiges Manifest-Format');
    manifest = raw;
  } catch {
    return { ok: false, error: { code: 'E_INTEGRITY', message: 'Integritätsmanifest nicht gefunden oder beschädigt.' } };
  }

  const failed: string[] = [];
  for (const [file, expected] of Object.entries(manifest.files)) {
    try {
      if (sha256File(path.join(appDir, file)) !== expected) failed.push(file);
    } catch {
      failed.push(file);
    }
  }

  if (failed.length > 0) {
    return { ok: false, error: { code: 'E_INTEGRITY', message: `Datei-Integrität verletzt: ${failed.join(', ')}` } };
  }

  return { ok: true, value: undefined };
}
