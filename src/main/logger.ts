import { app } from 'electron';
import path from 'node:path';
import fs from 'node:fs';

const MAX_SIZE = 5 * 1024 * 1024;
const NUM_FILES = 3;
const LOG_DIR = path.join(app.getPath('userData'), 'logs');
const LOG_BASE = path.join(LOG_DIR, 'launcher');

// Fields whose values are always redacted — matched by lowercase key name.
const SENSITIVE_FIELDS = new Set([
  'access_token', 'refresh_token', 'authorization', 'x-api-key', 'x-hwid',
  'token', 'hwid', 'hash', 'key', 'verifier', 'challenge',
  'sessiontoken', 'session_token', 'nexus_session', 'nonce', 'nexus_nonce', 'sessionid', 'session_id',
  'secret', 'password', 'cookie', 'set-cookie',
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
  return msg
    .replace(/\bBearer\s+[A-Za-z0-9._\-]+/g, 'Bearer [TOKEN]')
    // Query strings (OAuth code/state, signed download URLs) never reach the log file.
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s#]*/g, '$1?[REDACTED]')
    // Licence keys (XXXX-XXXX-XXXX) and 64-hex values (HWIDs, hashes).
    .replace(/\b[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}\b/gi, '[KEY]')
    .replace(/\b[0-9a-f]{64}\b/gi, '[HEX]');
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
