import { app } from 'electron';
import path from 'node:path';
import fs from 'node:fs';

const MAX_SIZE = 5 * 1024 * 1024;
const NUM_FILES = 3;
const LOG_DIR = path.join(app.getPath('userData'), 'logs');
const LOG_BASE = path.join(LOG_DIR, 'launcher');

// Fields whose values are always redacted — matched by lowercase key name.
const SENSITIVE_FIELDS = new Set([
  'access_token', 'refresh_token', 'authorization', 'x-api-key',
  'token', 'hwid', 'hash', 'key', 'verifier', 'challenge',
]);

function redactFields(obj: unknown, depth = 0): unknown {
  if (depth > 8 || obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return (obj as unknown[]).map(v => redactFields(v, depth + 1));
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    result[k] = SENSITIVE_FIELDS.has(k.toLowerCase()) ? '[REDACTED]' : redactFields(v, depth + 1);
  }
  return result;
}

// Strip Bearer tokens from raw message strings (e.g. logged HTTP headers).
function redactMessage(msg: string): string {
  return msg.replace(/\bBearer\s+[A-Za-z0-9._\-]+/g, 'Bearer [TOKEN]');
}

function rotate(): void {
  const current = `${LOG_BASE}-0.log`;
  try {
    if (!fs.existsSync(current)) return;
    if (fs.statSync(current).size < MAX_SIZE) return;
    for (let i = NUM_FILES - 1; i > 0; i--) {
      const from = `${LOG_BASE}-${i - 1}.log`;
      const to = `${LOG_BASE}-${i}.log`;
      if (fs.existsSync(from)) {
        if (fs.existsSync(to)) fs.unlinkSync(to);
        fs.renameSync(from, to);
      }
    }
  } catch {
    // best effort
  }
}

export function log(level: 'info' | 'warn' | 'error', msg: string, fields?: Record<string, unknown>): void {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    rotate();
    const redactedMsg = redactMessage(msg);
    const fieldsStr = fields ? ' ' + JSON.stringify(redactFields(fields)) : '';
    const line = `${new Date().toISOString()} [${level.toUpperCase().padEnd(5)}] ${redactedMsg}${fieldsStr}\n`;
    fs.appendFileSync(`${LOG_BASE}-0.log`, line, 'utf8');
  } catch {
    // never crash on logging failure
  }
}
