// Licence core: key generation, redeem, device binding, device-change quota.
// Plaintext keys are never stored: licence_keys holds only key_hash and key_hint (last 4
// characters). key_hash is HMAC-SHA-256 with the Worker secret KEY_PEPPER, so a database dump
// alone cannot be searched for keys; keys created before the pepper keep their plain SHA-256 hash
// and are still found. Every function takes `now` (Unix s) explicitly.
import { hmacSha256hex, sha256hex } from './crypto.js';
import { appendAuditRaw } from './session.js';
import type { Env, LicenceKeyRow, LicenceRow } from '../types.js';

export type Tier = '1d' | '3d' | '1w' | '1m' | 'lifetime';
export type LicenceStatus = 'none' | 'active' | 'expired' | 'revoked' | 'hwid_mismatch';

export const TIERS: Record<Tier, { label: string; seconds: number | null; rank: number }> = {
  '1d':     { label: '1 Day',    seconds: 86400,   rank: 1 },
  '3d':     { label: '3 Days',   seconds: 259200,  rank: 2 },
  '1w':     { label: '1 Week',   seconds: 604800,  rank: 3 },
  '1m':     { label: '1 Month',  seconds: 2592000, rank: 4 },
  lifetime: { label: 'Lifetime', seconds: null,    rank: 5 },
};

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';  // 32 characters, no 0/1/I/O
const QUOTA_WINDOW_S = 30 * 86400;
const QUOTA_MAX = 2;

const TIER_NAMES = Object.keys(TIERS) as Tier[];

function isTier(v: string): v is Tier {
  return (TIER_NAMES as string[]).includes(v);
}

// SQL fragments generated from TIERS (constants only, never user input).
// Unknown tier values map to NULL: as a tier that violates NOT NULL and fails the whole batch.
const TIER_IN_SQL = TIER_NAMES.map(t => `'${t}'`).join(', ');
function secondsSql(col: string): string {
  return `CASE ${col} ${TIER_NAMES.map(t => `WHEN '${t}' THEN ${TIERS[t].seconds ?? 'NULL'}`).join(' ')} END`;
}
function rankSql(col: string): string {
  return `CASE ${col} ${TIER_NAMES.map(t => `WHEN '${t}' THEN ${TIERS[t].rank}`).join(' ')} END`;
}

// ---- keys ------------------------------------------------------------------------------------

export function generateKey(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, b => ALPHABET[b & 31]).join('');  // 256 / 32: uniform
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

export function normalizeKey(raw: string): string | null {
  const s = raw.toUpperCase().replace(/[\s-]/g, '');
  if (!/^[A-Z0-9]{12}$/.test(s)) return null;
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

// The hash a new key is stored under.
/** createKeys refuses to run without KEY_PEPPER: plain SHA-256 of a 60-bit key is crackable. */
export class MissingPepperError extends Error {
  constructor() { super('KEY_PEPPER is not set'); this.name = 'MissingPepperError'; }
}

async function storedHash(env: Env, key: string): Promise<string> {
  if (!env.KEY_PEPPER) throw new MissingPepperError();
  return hmacSha256hex(env.KEY_PEPPER, key);
}

// Every hash a stored key can have: peppered first, then the pre-pepper SHA-256.
async function hashCandidates(env: Env, key: string): Promise<string[]> {
  const plain = await sha256hex(key);
  return env.KEY_PEPPER ? [await hmacSha256hex(env.KEY_PEPPER, key), plain] : [plain];
}

// Last 4 characters as typed by an admin ("ABCD", "…abcd", "-ABCD"); null when not a valid hint.
export function normalizeHint(raw: string): string | null {
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return s.length === 4 ? s : null;
}

export async function createKeys(
  env: Env,
  opts: { tier: Tier; count: number; createdBy: string; note?: string; now: number },
): Promise<string[]> {
  if (!isTier(opts.tier)) throw new RangeError(`unknown tier ${opts.tier}`);
  if (!Number.isInteger(opts.count) || opts.count < 1) throw new RangeError('count must be a positive integer');
  const keys = new Set<string>();
  while (keys.size < opts.count) keys.add(generateKey());
  const stmts = [];
  for (const key of keys) {
    stmts.push(env.DB.prepare(`
      INSERT INTO licence_keys (key_hash, key_hint, tier, created_by, created_at, note)
      VALUES (?, ?, ?, ?, ?, ?)
    `).bind(await storedHash(env, key), key.slice(-4), opts.tier, opts.createdBy, opts.now, opts.note ?? null));
  }
  await env.DB.batch(stmts);
  await appendAuditRaw(env, opts.createdBy, 'licence_keys_create', {
    tier: opts.tier, count: keys.size, key_hints: [...keys].map(k => k.slice(-4)),
  });
  return [...keys];
}

export async function findKey(env: Env, rawKey: string): Promise<LicenceKeyRow | null> {
  const key = normalizeKey(rawKey);
  if (!key) return null;
  const hashes = await hashCandidates(env, key);
  return env.DB.prepare(`SELECT * FROM licence_keys WHERE key_hash IN (${hashes.map(() => '?').join(', ')})`)
    .bind(...hashes).first<LicenceKeyRow>();
}

async function findLicence(env: Env, discordId: string): Promise<LicenceRow | null> {
  return env.DB.prepare('SELECT * FROM licences WHERE discord_id = ?').bind(discordId).first<LicenceRow>();
}

// ---- redeem ----------------------------------------------------------------------------------

// Consumes the key and creates or extends the licence in one batch. Rules (spec, Laufzeit):
// - runtime starts at redemption; an active licence is extended from max(now, expires_at);
// - while active the higher-rank tier is kept; after expiry the new key's tier replaces it;
// - lifetime (expires_at NULL) is final;
// - the first redemption binds hwid; a bound hwid is never overwritten here;
// - the same key again from the same account and device is ok and changes nothing (redeemFailure).
// Parameters of both statements: ?1 discordId, ?2 now, ?3 hwid, ?4 key hash.
//
// Both statements carry the same guard, so in the one batch transaction either both write or
// neither does. The upsert runs first; what it writes (an existing or new licence bound to ?3,
// revoked_at untouched) does not change the guard's value for the consume UPDATE after it.
const KEY_GUARD_SQL =
  'licence_keys.key_hash = ?4 AND licence_keys.redeemed_by IS NULL AND licence_keys.revoked_at IS NULL';
const ACCOUNT_GUARD_SQL = `NOT EXISTS (
  SELECT 1 FROM licences AS l
  WHERE l.discord_id = ?1 AND (l.revoked_at IS NOT NULL OR (l.hwid IS NOT NULL AND l.hwid <> ?3))
)`;

const UPSERT_LICENCE_SQL = `
  INSERT INTO licences (discord_id, tier, expires_at, hwid)
  SELECT ?1,
         CASE WHEN licence_keys.tier IN (${TIER_IN_SQL}) THEN licence_keys.tier END,
         ?2 + ${secondsSql('licence_keys.tier')},
         ?3
  FROM licence_keys
  WHERE ${KEY_GUARD_SQL} AND ${ACCOUNT_GUARD_SQL}
  ON CONFLICT(discord_id) DO UPDATE SET
    tier = CASE
      WHEN licences.expires_at IS NULL THEN licences.tier
      WHEN excluded.expires_at IS NULL THEN excluded.tier
      WHEN licences.expires_at > ?2
       AND ${rankSql('licences.tier')} > ${rankSql('excluded.tier')} THEN licences.tier
      ELSE excluded.tier
    END,
    expires_at = CASE
      WHEN licences.expires_at IS NULL OR excluded.expires_at IS NULL THEN NULL
      ELSE max(licences.expires_at, ?2) + (excluded.expires_at - ?2)
    END,
    hwid = COALESCE(licences.hwid, excluded.hwid)
  RETURNING tier, expires_at
`;

const CONSUME_KEY_SQL = `
  UPDATE licence_keys SET redeemed_by = ?1, redeemed_at = ?2
  WHERE ${KEY_GUARD_SQL} AND ${ACCOUNT_GUARD_SQL}
`;

export async function redeemKey(
  env: Env,
  opts: { discordId: string; rawKey: string; hwid: string; now: number },
): Promise<{ ok: true; tier: Tier; expiresAt: number | null } | { ok: false; code: string }> {
  const { discordId, hwid, now } = opts;
  const key = normalizeKey(opts.rawKey);
  if (!key) return { ok: false, code: 'E_LICENCE_INVALID' };
  if (!hwid) return { ok: false, code: 'E_HWID_MISMATCH' };

  // Account checks first, for the error code; on failure the key is left untouched.
  // They are repeated as SQL guards in the batch, which is what makes the write safe.
  const licence = await findLicence(env, discordId);
  if (licence?.revoked_at != null) return { ok: false, code: 'E_LICENCE_REVOKED' };
  if (licence?.hwid != null && licence.hwid !== hwid) return { ok: false, code: 'E_HWID_MISMATCH' };

  // The batch below matches the stored hash exactly, whichever scheme the key was created with.
  const row = await findKey(env, key);
  if (!row) return { ok: false, code: 'E_LICENCE_INVALID' };
  const keyHash = row.key_hash;
  const [upsert, consume] = await env.DB.batch([
    env.DB.prepare(UPSERT_LICENCE_SQL).bind(discordId, now, hwid, keyHash),
    env.DB.prepare(CONSUME_KEY_SQL).bind(discordId, now, hwid, keyHash),
  ]);

  const result = (upsert?.results as { tier: string; expires_at: number | null }[] | undefined)?.[0];
  const consumed = consume?.meta.changes === 1;
  if (!result && !consumed) return redeemFailure(env, keyHash, discordId, hwid);
  if (!result || !consumed || !isTier(result.tier)) {
    throw new Error('licence redeem: upsert and consume disagree');
  }
  await appendAuditRaw(env, discordId, 'licence_redeem', {
    key_hint: key.slice(-4), tier: result.tier, expires_at: result.expires_at,
  });
  return { ok: true, tier: result.tier, expiresAt: result.expires_at };
}

// After a batch that wrote nothing: which guard failed. Key state first, then the account.
// One exception: the key was already redeemed by this account. A retry (launcher timeout, audit
// error after the commit) then answers like the first redeem with the licence as it is now, as long
// as that licence is not revoked and bound to this device. Nothing is written or audited.
async function redeemFailure(
  env: Env, keyHash: string, discordId: string, hwid: string,
): Promise<{ ok: true; tier: Tier; expiresAt: number | null } | { ok: false; code: string }> {
  const invalid = { ok: false, code: 'E_LICENCE_INVALID' } as const;
  const key = await env.DB.prepare('SELECT redeemed_by, revoked_at FROM licence_keys WHERE key_hash = ?')
    .bind(keyHash).first<{ redeemed_by: string | null; revoked_at: number | null }>();
  if (!key) return invalid;
  const licence = await findLicence(env, discordId);
  if (key.redeemed_by !== null) {
    if (key.redeemed_by === discordId && licence && licence.revoked_at === null
        && licence.hwid === hwid && isTier(licence.tier)) {
      return { ok: true, tier: licence.tier, expiresAt: licence.expires_at };
    }
    return invalid;
  }
  if (key.revoked_at !== null) return { ok: false, code: 'E_LICENCE_REVOKED' };
  if (licence?.revoked_at != null) return { ok: false, code: 'E_LICENCE_REVOKED' };
  if (licence?.hwid != null && licence.hwid !== hwid) return { ok: false, code: 'E_HWID_MISMATCH' };
  return invalid;
}

// ---- state -----------------------------------------------------------------------------------

function isActive(row: LicenceRow, now: number): boolean {
  return row.expires_at === null || row.expires_at > now;
}

function evaluate(row: LicenceRow, hwid: string, now: number): LicenceStatus {
  if (row.revoked_at !== null) return 'revoked';
  if (!hwid || (row.hwid !== null && row.hwid !== hwid)) return 'hwid_mismatch';
  return isActive(row, now) ? 'active' : 'expired';
}

function view(row: LicenceRow, status: LicenceStatus) {
  return { status, tier: isTier(row.tier) ? row.tier : null, expiresAt: row.expires_at };
}

// Binds hwid when the licence is active and no device is bound.
export async function licenceState(
  env: Env,
  opts: { discordId: string; hwid: string; now: number },
): Promise<{ status: LicenceStatus; tier: Tier | null; expiresAt: number | null }> {
  const { discordId, hwid, now } = opts;
  let row = await findLicence(env, discordId);
  if (!row) return { status: 'none', tier: null, expiresAt: null };
  let status = evaluate(row, hwid, now);
  if (status === 'active' && row.hwid === null) {
    await env.DB.prepare(`
      UPDATE licences SET hwid = ?
      WHERE discord_id = ? AND hwid IS NULL AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
    `).bind(hwid, discordId, now).run();
    // Re-read: a concurrent request may have bound another device first.
    row = await findLicence(env, discordId);
    if (!row) return { status: 'none', tier: null, expiresAt: null };
    status = evaluate(row, hwid, now);
  }
  return view(row, status);
}

export interface KeyView {
  hint: string; tier: string; createdBy: string; createdAt: number; redeemedBy: string | null;
  redeemedAt: number | null; revoked: boolean; expiresAt: number | null; note: string | null;
}

async function keyView(env: Env, row: LicenceKeyRow): Promise<KeyView> {
  // expiresAt: the redeemer's licence expiry; null when not redeemed or lifetime.
  const licence = row.redeemed_by ? await findLicence(env, row.redeemed_by) : null;
  return {
    hint: row.key_hint,
    tier: row.tier,
    createdBy: row.created_by,
    createdAt: row.created_at,
    redeemedBy: row.redeemed_by,
    redeemedAt: row.redeemed_at,
    revoked: row.revoked_at !== null,
    expiresAt: licence?.expires_at ?? null,
    note: row.note,
  };
}

// `now` is part of the interface for callers that show remaining runtime; the row data is absolute.
export async function keyInfo(env: Env, rawKey: string, _now: number): Promise<KeyView | null> {
  const row = await findKey(env, rawKey);
  return row ? keyView(env, row) : null;
}

// Keys whose last 4 characters are `hint` (normalised). Several keys can share a hint.
export async function keysByHint(env: Env, hint: string, limit = 10): Promise<KeyView[]> {
  const rows = await env.DB.prepare(
    'SELECT * FROM licence_keys WHERE key_hint = ? ORDER BY created_at DESC LIMIT ?',
  ).bind(hint, limit).all<LicenceKeyRow>();
  return Promise.all((rows.results ?? []).map(r => keyView(env, r)));
}

// ---- key list --------------------------------------------------------------------------------

export type KeyFilter = 'active' | 'unused' | 'expired' | 'revoked' | 'all';
export const KEY_FILTERS: readonly KeyFilter[] = ['active', 'unused', 'expired', 'revoked', 'all'];

// State of one key as an admin reads it. The runtime belongs to the redeemer's account licence.
export type KeyState = 'unused' | 'active' | 'expired' | 'revoked';

export interface KeyListRow {
  hint: string; tier: string; state: KeyState; createdBy: string; createdAt: number;
  redeemedBy: string | null; redeemedAt: number | null; username: string | null;
  expiresAt: number | null; deviceBound: boolean; note: string | null;
}

// ?1 is always `now`. Constant SQL only; the values are bound.
const KEY_STATE_SQL: Record<Exclude<KeyFilter, 'all'>, string> = {
  unused: 'k.redeemed_by IS NULL AND k.revoked_at IS NULL',
  active: `k.redeemed_by IS NOT NULL AND l.discord_id IS NOT NULL AND l.revoked_at IS NULL
           AND (l.expires_at IS NULL OR l.expires_at > ?1)`,
  expired: `k.redeemed_by IS NOT NULL AND l.discord_id IS NOT NULL AND l.revoked_at IS NULL
            AND l.expires_at IS NOT NULL AND l.expires_at <= ?1`,
  revoked: 'k.revoked_at IS NOT NULL OR (k.redeemed_by IS NOT NULL AND l.revoked_at IS NOT NULL)',
};

export async function listKeys(
  env: Env,
  opts: { filter: KeyFilter; redeemer?: string; tier?: Tier; now: number; limit: number },
): Promise<{ total: number; rows: KeyListRow[] }> {
  // ?1 is referenced in every query, so the number of bound values always matches.
  const where = ['?1 IS NOT NULL'];
  if (opts.filter !== 'all') where.push(`(${KEY_STATE_SQL[opts.filter]})`);
  const args: (string | number)[] = [opts.now];
  if (opts.redeemer) { args.push(opts.redeemer); where.push(`k.redeemed_by = ?${args.length}`); }
  if (opts.tier) { args.push(opts.tier); where.push(`k.tier = ?${args.length}`); }
  const from = `FROM licence_keys AS k
    LEFT JOIN licences AS l ON l.discord_id = k.redeemed_by
    LEFT JOIN users AS u ON u.discord_id = k.redeemed_by
    WHERE ${where.join(' AND ')}`;

  const total = await env.DB.prepare(`SELECT COUNT(*) AS n ${from}`).bind(...args).first<{ n: number }>();
  args.push(opts.limit);
  const rows = await env.DB.prepare(`
    SELECT k.key_hint, k.tier, k.created_by, k.created_at, k.redeemed_by, k.redeemed_at,
           k.revoked_at AS key_revoked_at, k.note,
           l.discord_id AS l_id, l.expires_at, l.revoked_at AS licence_revoked_at, l.hwid AS l_hwid,
           u.username
    ${from}
    ORDER BY COALESCE(k.redeemed_at, k.created_at) DESC
    LIMIT ?${args.length}
  `).bind(...args).all<{
    key_hint: string; tier: string; created_by: string; created_at: number; redeemed_by: string | null;
    redeemed_at: number | null; key_revoked_at: number | null; note: string | null; l_id: string | null;
    expires_at: number | null; licence_revoked_at: number | null; l_hwid: string | null; username: string | null;
  }>();

  return {
    total: total?.n ?? 0,
    rows: (rows.results ?? []).map(r => {
      const state: KeyState =
        r.key_revoked_at !== null || r.licence_revoked_at !== null ? 'revoked'
        : r.redeemed_by === null ? 'unused'
        : r.l_id !== null && (r.expires_at === null || r.expires_at > opts.now) ? 'active'
        : 'expired';
      return {
        hint: r.key_hint, tier: r.tier, state, createdBy: r.created_by, createdAt: r.created_at,
        redeemedBy: r.redeemed_by, redeemedAt: r.redeemed_at, username: r.username,
        expiresAt: r.l_id !== null ? r.expires_at : null, deviceBound: r.l_hwid !== null, note: r.note,
      };
    }),
  };
}

// ---- account ---------------------------------------------------------------------------------

// What an admin needs about one account besides the licence: name, last login, open sessions, keys.
export async function accountInfo(env: Env, discordId: string, now: number): Promise<{
  username: string | null; lastLogin: number | null; activeSessions: number;
  keys: { hint: string; tier: string; redeemedAt: number | null }[];
}> {
  const [user, login, sessions, keys] = await Promise.all([
    env.DB.prepare('SELECT username FROM users WHERE discord_id = ?').bind(discordId).first<{ username: string }>(),
    env.DB.prepare(
      "SELECT MAX(created_at) AS t FROM audit_log WHERE discord_id = ? AND action = 'login'",
    ).bind(discordId).first<{ t: number | null }>(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE discord_id = ? AND expires_at > ?')
      .bind(discordId, now).first<{ n: number }>(),
    env.DB.prepare(
      'SELECT key_hint, tier, redeemed_at FROM licence_keys WHERE redeemed_by = ? ORDER BY redeemed_at DESC LIMIT 10',
    ).bind(discordId).all<{ key_hint: string; tier: string; redeemed_at: number | null }>(),
  ]);
  return {
    username: user?.username ?? null,
    lastLogin: login?.t ?? null,
    activeSessions: sessions?.n ?? 0,
    keys: (keys.results ?? []).map(k => ({ hint: k.key_hint, tier: k.tier, redeemedAt: k.redeemed_at })),
  };
}

export async function licenceInfo(env: Env, discordId: string, now: number): Promise<{
  tier: string; expiresAt: number | null; status: LicenceStatus; deviceBound: boolean; resetsLast30d: number;
} | null> {
  const row = await findLicence(env, discordId);
  if (!row) return null;
  const resets = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM hwid_resets WHERE discord_id = ? AND created_at > ?',
  ).bind(discordId, now - QUOTA_WINDOW_S).first<{ n: number }>();
  const status: LicenceStatus = row.revoked_at !== null ? 'revoked' : isActive(row, now) ? 'active' : 'expired';
  return {
    tier: row.tier,
    expiresAt: row.expires_at,
    status,
    deviceBound: row.hwid !== null,
    resetsLast30d: resets?.n ?? 0,
  };
}

// ---- admin actions ---------------------------------------------------------------------------

// Unredeemed key: the key becomes invalid. Redeemed key: the redeemer's licence is revoked.
export async function revokeKey(
  env: Env,
  opts: { rawKey: string; by: string; now: number },
): Promise<'key' | 'licence' | 'unknown'> {
  const key = normalizeKey(opts.rawKey);
  if (!key) return 'unknown';
  const row = await findKey(env, key);
  if (!row) return 'unknown';
  const keyHash = row.key_hash;
  // Races with redeemKey are safe: redeem requires revoked_at IS NULL, this requires redeemed_by IS NULL.
  const k = await env.DB.prepare(`
    UPDATE licence_keys SET revoked_at = COALESCE(revoked_at, ?), revoked_by = COALESCE(revoked_by, ?)
    WHERE key_hash = ? AND redeemed_by IS NULL
  `).bind(opts.now, opts.by, keyHash).run();
  if (k.meta.changes === 1) {
    await appendAuditRaw(env, opts.by, 'licence_key_revoke', { key_hint: key.slice(-4) });
    return 'key';
  }
  const l = await env.DB.prepare(`
    UPDATE licences SET revoked_at = COALESCE(revoked_at, ?)
    WHERE discord_id = (SELECT redeemed_by FROM licence_keys WHERE key_hash = ?)
  `).bind(opts.now, keyHash).run();
  if (l.meta.changes === 1) {
    await appendAuditRaw(env, opts.by, 'licence_revoke', { key_hint: key.slice(-4) });
    return 'licence';
  }
  return 'unknown';
}

// Locks an account's licence directly, without knowing a key. The launcher sees it at its next
// /session/validate: at start, and every 30 s while the payload runs (which then stops).
export async function revokeLicence(
  env: Env,
  opts: { discordId: string; by: string; now: number },
): Promise<'revoked' | 'already' | 'no_licence'> {
  const r = await env.DB.prepare(
    'UPDATE licences SET revoked_at = ? WHERE discord_id = ? AND revoked_at IS NULL',
  ).bind(opts.now, opts.discordId).run();
  if (r.meta.changes === 1) {
    await appendAuditRaw(env, opts.by, 'licence_revoke', { discord_id: opts.discordId });
    return 'revoked';
  }
  return (await findLicence(env, opts.discordId)) ? 'already' : 'no_licence';
}

export async function unrevokeLicence(env: Env, discordId: string): Promise<boolean> {
  const r = await env.DB.prepare(
    'UPDATE licences SET revoked_at = NULL WHERE discord_id = ? AND revoked_at IS NOT NULL',
  ).bind(discordId).run();
  if (r.meta.changes !== 1) return false;
  await appendAuditRaw(env, discordId, 'licence_unrevoke');
  return true;
}

// Unbinds the device. At most QUOTA_MAX resets (forced ones included) in QUOTA_WINDOW_S unless forced.
// Quota check, unbinding and log entry happen in one batch, so concurrent resets cannot exceed it.
// Both statements carry the same guard (parameters ?1 discordId, ?3 forced, ?4 now). The UPDATE runs
// first because it does not change the guard's value; the INSERT after it would (it adds a reset).
const RESET_GUARD_SQL = `EXISTS (SELECT 1 FROM licences WHERE discord_id = ?1)
  AND (?3 = 1 OR (SELECT COUNT(*) FROM hwid_resets
                  WHERE discord_id = ?1 AND created_at > ?4 - ${QUOTA_WINDOW_S}) < ${QUOTA_MAX})`;

export async function resetDevice(
  env: Env,
  opts: { discordId: string; by: string; force: boolean; now: number },
): Promise<'reset' | 'quota' | 'no_licence'> {
  const { discordId, by, now } = opts;
  const forced = opts.force ? 1 : 0;
  const [unbind, log] = await env.DB.batch([
    env.DB.prepare(`
      UPDATE licences SET hwid = NULL, hwid_changes = hwid_changes + 1
      WHERE discord_id = ?1 AND ${RESET_GUARD_SQL}
    `).bind(discordId, by, forced, now),
    env.DB.prepare(`
      INSERT INTO hwid_resets (discord_id, reset_by, forced, created_at)
      SELECT ?1, ?2, ?3, ?4 WHERE ${RESET_GUARD_SQL}
    `).bind(discordId, by, forced, now),
  ]);
  const unbound = unbind?.meta.changes === 1;
  if (unbound !== (log?.meta.changes === 1)) throw new Error('resetDevice: unbind and log disagree');
  if (unbound) {
    await appendAuditRaw(env, by, 'licence_device_reset', { discord_id: discordId, forced: opts.force });
    return 'reset';
  }
  return (await findLicence(env, discordId)) ? 'quota' : 'no_licence';
}
