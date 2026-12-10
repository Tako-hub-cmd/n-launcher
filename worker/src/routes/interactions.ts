// POST /interactions: Discord sends slash commands and button clicks here.
// Every request is signature-checked; every command is admin-checked on the server, whatever
// Discord's command permissions say. All command replies are ephemeral and in English.
// Buttons: routes/tickets.ts (tickets) and routes/verify.ts (verify:start).
import { errorText } from '../lib/errors-en.js';
import {
  actorOf, ephemeral, InteractionType, isAdmin, isFreshTimestamp, subcommandOf, verifyInteraction,
  type Interaction, type InteractionOption,
} from '../lib/interactions.js';
import {
  accountInfo, createKeys, KEY_FILTERS, MissingPepperError, keyInfo, keysByHint, licenceInfo, listKeys, normalizeHint, normalizeKey,
  resetDevice, revokeKey, revokeLicence, TIERS, unrevokeLicence,
  type KeyFilter, type KeyListRow, type KeyState, type KeyView, type LicenceStatus, type Tier,
} from '../lib/licence.js';
import { appendAuditRaw } from '../lib/session.js';
import type { Env } from '../types.js';
import { handleComponent } from './tickets.js';

const MAX_KEYS = 10;
const LIST_MAX = 15;            // rows per /key list reply; keeps it under Discord's 2000 characters
const TEXT_MAX = 200;           // note, reason
const SNOWFLAKE = /^\d{1,20}$/;

export async function handleInteraction(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  // Read once as text: the signature covers exactly these bytes.
  const body = await request.text();
  const signature = request.headers.get('x-signature-ed25519') ?? '';
  const timestamp = request.headers.get('x-signature-timestamp') ?? '';
  const now = Math.floor(Date.now() / 1000);
  const valid = !!env.DISCORD_PUBLIC_KEY
    && isFreshTimestamp(timestamp, now)
    && await verifyInteraction(env.DISCORD_PUBLIC_KEY, signature, timestamp, body);
  if (!valid) return new Response('invalid request signature', { status: 401 });

  let interaction: Interaction;
  try {
    interaction = JSON.parse(body) as Interaction;
  } catch {
    return new Response('invalid JSON', { status: 400 });
  }
  if (!interaction || typeof interaction !== 'object') return new Response('invalid interaction', { status: 400 });

  switch (interaction.type) {
    case InteractionType.PING:
      return Response.json({ type: 1 });
    case InteractionType.COMMAND:
      return runCommand(interaction, env, now);
    case InteractionType.COMPONENT:
      return handleComponent(interaction, env, ctx);
    default:
      return new Response('unknown interaction type', { status: 400 });
  }
}

// ---- commands --------------------------------------------------------------------------------

type Options = Map<string, InteractionOption['value']>;
interface CommandCall { env: Env; admin: string; opts: Options; now: number }
type CommandHandler = (c: CommandCall) => Promise<Response>;

const HANDLERS = new Map<string, CommandHandler>([
  ['key create', keyCreate],
  ['key list', keyList],
  ['key info', keyShow],
  ['key revoke', keyRevoke],
  ['license info', licenceShow],
  ['license revoke', licenceRevoke],
  ['license reset-device', licenceResetDevice],
  ['license unrevoke', licenceUnrevoke],
]);

async function runCommand(interaction: Interaction, env: Env, now: number): Promise<Response> {
  const admin = actorOf(interaction)?.id;
  if (!isAdmin(interaction, env) || !admin) {
    return ephemeral(`${errorText('E_FORBIDDEN')} \`/key\` and \`/license\` are for admins only.`);
  }
  const sub = subcommandOf(interaction);
  const handler = sub ? HANDLERS.get(`${interaction.data?.name} ${sub.name}`) : undefined;
  if (!sub || !handler) return ephemeral('Unknown command.');
  try {
    return await handler({ env, admin, opts: sub.options, now });
  } catch (err) {
    console.error('interaction command failed:', err instanceof Error ? err.message : 'unknown error');
    return ephemeral('Something went wrong. Please try again.');
  }
}

// ---- formatting ------------------------------------------------------------------------------

const isTier = (v: unknown): v is Tier => typeof v === 'string' && Object.hasOwn(TIERS, v);
const tierLabel = (tier: string) => (isTier(tier) ? TIERS[tier].label : tier);
const when = (unixS: number) => `<t:${unixS}:f>`;
const yesNo = (b: boolean) => (b ? 'yes' : 'no');

function expiry(expiresAt: number | null, now: number): string {
  if (expiresAt === null) return 'never (lifetime)';
  return `${when(expiresAt)} (<t:${expiresAt}:R>)${expiresAt <= now ? ', expired' : ''}`;
}

const STATUS_LABEL: Record<LicenceStatus, string> = {
  none: 'none', active: 'active', expired: 'expired', revoked: 'revoked', hwid_mismatch: 'different device',
};

const KEY_STATE_LABEL: Record<KeyState, string> = {
  unused: 'unused', active: 'active', expired: 'expired', revoked: 'revoked',
};
const FILTER_LABEL: Record<KeyFilter, string> = {
  active: 'active', unused: 'unused', expired: 'expired', revoked: 'revoked', all: '',
};

// One line per key: hint, tier, state, who redeemed it and until when.
function keyLine(r: KeyListRow): string {
  const head = `\`…${r.hint}\` · ${tierLabel(r.tier)} · **${KEY_STATE_LABEL[r.state]}**`;
  if (!r.redeemedBy) return `${head} · created ${when(r.createdAt)} by <@${r.createdBy}>`;
  const until = r.state === 'active'
    ? (r.expiresAt === null ? 'lifetime' : `ends <t:${r.expiresAt}:R>`)
    : r.state === 'expired' && r.expiresAt !== null ? `ended <t:${r.expiresAt}:R>` : null;
  return [head, `<@${r.redeemedBy}>`, until, r.deviceBound ? 'device bound' : null].filter(Boolean).join(' · ');
}

// ---- option parsing (the client's option constraints are not trusted) -------------------------

function keyOption(opts: Options): { key: string; hint: string } | null {
  const raw = opts.get('key');
  const key = typeof raw === 'string' ? normalizeKey(raw.slice(0, 64)) : null;
  return key ? { key, hint: key.slice(-4) } : null;
}

function userOption(opts: Options): string | null {
  const v = opts.get('user');
  return typeof v === 'string' && SNOWFLAKE.test(v) ? v : null;
}

// undefined: not given; null: given but invalid.
function textOption(opts: Options, name: string): string | undefined | null {
  const v = opts.get(name);
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.length > TEXT_MAX) return null;
  return v.trim() || undefined;
}

const badKey = () => ephemeral("That's not a valid key. Format: `XXXX-XXXX-XXXX`.");
const badUser = () => ephemeral('Please pick a valid user.');
const noLicence = (user: string) => ephemeral(`<@${user}> has no license.`);

// ---- /key ------------------------------------------------------------------------------------

async function keyCreate({ env, admin, opts, now }: CommandCall): Promise<Response> {
  const tier = opts.get('tier');
  if (!isTier(tier)) {
    return ephemeral(`Unknown tier. Allowed: ${Object.values(TIERS).map(t => t.label).join(', ')}.`);
  }
  const count = opts.get('count') ?? 1;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > MAX_KEYS) {
    return ephemeral(`Count must be between 1 and ${MAX_KEYS}.`);
  }
  const note = textOption(opts, 'note');
  if (note === null) return ephemeral(`The note can be at most ${TEXT_MAX} characters.`);

  // createKeys audits the admin id and the key hints; the plaintext keys exist only in this reply.
  let keys: string[];
  try {
    keys = await createKeys(env, { tier, count, createdBy: admin, note, now });
  } catch (err) {
    if (err instanceof MissingPepperError) {
      return ephemeral('Keys cannot be created yet: the Worker secret `KEY_PEPPER` is not set. '
        + 'Set it once with `wrangler secret put KEY_PEPPER` and never change it afterwards.');
    }
    throw err;
  }
  return ephemeral([
    `${keys.length} ${keys.length === 1 ? 'key' : 'keys'}, tier **${TIERS[tier].label}**:`,
    '```', ...keys, '```',
    'The runtime starts when the key is redeemed. This is the only place the keys are shown in plain text.',
  ].join('\n'));
}

// /key info takes the full key or, since admins rarely keep the plaintext, its last 4 characters.
async function keyShow({ env, opts, now }: CommandCall): Promise<Response> {
  const raw = opts.get('key');
  const text = typeof raw === 'string' ? raw.slice(0, 64) : '';
  const k = keyOption(opts);
  if (k) {
    const info = await keyInfo(env, k.key, now);
    if (!info) return ephemeral(`Key …${k.hint} not found.`);
    return ephemeral((await keyDetail(env, info, now)).join('\n'));
  }
  const hint = normalizeHint(text);
  if (!hint) return ephemeral("That's not a valid key. Format: `XXXX-XXXX-XXXX` or the last 4 characters.");
  const matches = await keysByHint(env, hint);
  if (matches.length === 0) return ephemeral(`No key ends in …${hint}.`);
  if (matches.length === 1) return ephemeral((await keyDetail(env, matches[0]!, now)).join('\n'));
  return ephemeral([
    `${matches.length} keys end in …${hint}. Use the full key to pick one:`,
    ...matches.map(m => `· ${tierLabel(m.tier)}, created ${when(m.createdAt)}, ` +
      (m.redeemedBy ? `redeemed by <@${m.redeemedBy}>` : m.revoked ? 'revoked' : 'unused')),
  ].join('\n'));
}

async function keyDetail(env: Env, info: KeyView, now: number): Promise<string[]> {
  const lines = [
    `**Key …${info.hint}**`,
    `Tier: ${tierLabel(info.tier)}`,
    `Created: by <@${info.createdBy}>, ${when(info.createdAt)}`,
    `Key revoked: ${yesNo(info.revoked)}`,
  ];
  if (info.note) lines.push(`Note: ${info.note}`);
  // keyInfo.expiresAt is null for both "not redeemed" and "lifetime": decide by redeemedBy.
  if (!info.redeemedBy) {
    lines.push('Redeemed: not yet', 'Expires: the runtime starts when the key is redeemed');
    return lines;
  }
  lines.push(`Redeemed: by <@${info.redeemedBy}>${info.redeemedAt !== null ? `, ${when(info.redeemedAt)}` : ''}`);
  const [licence, account] = await Promise.all([
    licenceInfo(env, info.redeemedBy, now), accountInfo(env, info.redeemedBy, now),
  ]);
  if (!licence) {
    lines.push('Expires: no license');
  } else {
    lines.push(
      `Expires: ${expiry(licence.expiresAt, now)}`,
      `License: ${STATUS_LABEL[licence.status]}`,
      `Device bound: ${yesNo(licence.deviceBound)}`,
    );
  }
  if (account.username) lines.push(`Discord name: ${account.username}`);
  lines.push(`Last launcher login: ${account.lastLogin !== null ? `${when(account.lastLogin)} (<t:${account.lastLogin}:R>)` : 'never'}`);
  return lines;
}

async function keyList({ env, opts, now }: CommandCall): Promise<Response> {
  const f = opts.get('status') ?? 'active';
  if (typeof f !== 'string' || !(KEY_FILTERS as readonly string[]).includes(f)) {
    return ephemeral(`Unknown status. Allowed: ${KEY_FILTERS.join(', ')}.`);
  }
  const filter = f as KeyFilter;
  let redeemer: string | undefined;
  if (opts.has('user')) {
    const u = userOption(opts);
    if (!u) return badUser();
    redeemer = u;
  }
  const t = opts.get('tier');
  if (t !== undefined && !isTier(t)) {
    return ephemeral(`Unknown tier. Allowed: ${Object.values(TIERS).map(x => x.label).join(', ')}.`);
  }
  const tier = t as Tier | undefined;

  const { total, rows } = await listKeys(env, { filter, redeemer, tier, now, limit: LIST_MAX });
  const scope = [
    `${FILTER_LABEL[filter]} ${total === 1 ? 'key' : 'keys'}`.trim(),
    tier ? `(${tierLabel(tier)})` : null,
    redeemer ? `of <@${redeemer}>` : null,
  ].filter(Boolean).join(' ');
  if (total === 0) return ephemeral(`No ${scope}.`);
  return ephemeral([
    `**${total} ${scope}**${total > rows.length ? `, newest ${rows.length} shown` : ''}`,
    ...rows.map(keyLine),
    '`/key info` with the last 4 characters shows one key in full.',
  ].join('\n'));
}

async function keyRevoke({ env, admin, opts, now }: CommandCall): Promise<Response> {
  const k = keyOption(opts);
  if (!k) return badKey();
  const reason = textOption(opts, 'reason');
  if (reason === null) return ephemeral(`The reason can be at most ${TEXT_MAX} characters.`);

  const result = await revokeKey(env, { rawKey: k.key, by: admin, now });
  if (result === 'unknown') return ephemeral(`Key …${k.hint} not found.`);
  // Read after revoking: redeemed_by of a key never changes once set.
  const affected = result === 'licence' ? (await keyInfo(env, k.key, now))?.redeemedBy ?? null : null;
  await appendAuditRaw(env, admin, 'admin_key_revoke', {
    key_hint: k.hint, result, discord_id: affected, reason: reason ?? null,
  });
  if (result === 'key') return ephemeral(`Key …${k.hint} revoked. It can no longer be redeemed.`);
  return ephemeral(
    `Key …${k.hint} was already redeemed. The license of <@${affected}> is now revoked. ` +
    'Undo with `/license unrevoke`.',
  );
}

// ---- /license --------------------------------------------------------------------------------

async function licenceShow({ env, opts, now }: CommandCall): Promise<Response> {
  const user = userOption(opts);
  if (!user) return badUser();
  const licence = await licenceInfo(env, user, now);
  if (!licence) return noLicence(user);
  const account = await accountInfo(env, user, now);
  return ephemeral([
    `**License of <@${user}>**`,
    `Tier: ${tierLabel(licence.tier)}`,
    `Expires: ${expiry(licence.expiresAt, now)}`,
    `Status: ${STATUS_LABEL[licence.status]}`,
    `Device bound: ${yesNo(licence.deviceBound)}`,
    `Device changes in the last 30 days: ${licence.resetsLast30d}`,
    `Last launcher login: ${account.lastLogin !== null ? `${when(account.lastLogin)} (<t:${account.lastLogin}:R>)` : 'never'}`,
    `Signed in right now: ${yesNo(account.activeSessions > 0)}`,
    `Keys redeemed: ${account.keys.length
      ? account.keys.map(k => `\`…${k.hint}\` ${tierLabel(k.tier)}`).join(', ')
      : 'none'}`,
  ].join('\n'));
}

async function licenceRevoke({ env, admin, opts, now }: CommandCall): Promise<Response> {
  const user = userOption(opts);
  if (!user) return badUser();
  const reason = textOption(opts, 'reason');
  if (reason === null) return ephemeral(`The reason can be at most ${TEXT_MAX} characters.`);
  const result = await revokeLicence(env, { discordId: user, by: admin, now });
  if (result === 'no_licence') return noLicence(user);
  if (result === 'already') return ephemeral(`The license of <@${user}> is already revoked.`);
  await appendAuditRaw(env, admin, 'admin_licence_revoke', { discord_id: user, reason: reason ?? null });
  return ephemeral(
    `License of <@${user}> revoked. A running launcher stops the session at its next check (about 30 seconds); ` +
    'a new start shows the lock. Undo with `/license unrevoke`.',
  );
}

async function licenceResetDevice({ env, admin, opts, now }: CommandCall): Promise<Response> {
  const user = userOption(opts);
  if (!user) return badUser();
  const force = opts.get('force') === true;
  // resetDevice audits the admin id and the affected account.
  const result = await resetDevice(env, { discordId: user, by: admin, force, now });
  if (result === 'no_licence') return noLicence(user);
  if (result === 'quota') {
    return ephemeral(
      `\`E_HWID_QUOTA\`: ${errorText('E_HWID_QUOTA')} <@${user}> has used all device changes for the ` +
      'last 30 days. Use `force:True` to reset anyway.',
    );
  }
  return ephemeral(
    `Device binding removed for <@${user}>${force ? ' (forced)' : ''}. ` +
    'The next redeem or check in the launcher binds the new device.',
  );
}

async function licenceUnrevoke({ env, admin, opts, now }: CommandCall): Promise<Response> {
  const user = userOption(opts);
  if (!user) return badUser();
  if (await unrevokeLicence(env, user)) {
    await appendAuditRaw(env, admin, 'admin_licence_unrevoke', { discord_id: user });
    return ephemeral(`License of <@${user}> unrevoked. The remaining runtime applies again.`);
  }
  return (await licenceInfo(env, user, now))
    ? ephemeral(`The license of <@${user}> is not revoked.`)
    : noLicence(user);
}
