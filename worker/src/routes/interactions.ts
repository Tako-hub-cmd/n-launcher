// POST /interactions: Discord sends slash commands and button clicks here.
// Every request is signature-checked; every command is admin-checked on the server, whatever
// Discord's command permissions say. All command replies are ephemeral.
import {
  actorOf, ephemeral, errorMessage, InteractionType, isAdmin, isFreshTimestamp, subcommandOf, verifyInteraction,
  type Interaction, type InteractionOption,
} from '../lib/interactions.js';
import {
  createKeys, keyInfo, licenceInfo, normalizeKey, resetDevice, revokeKey, TIERS, unrevokeLicence,
  type LicenceStatus, type Tier,
} from '../lib/licence.js';
import { appendAuditRaw } from '../lib/session.js';
import type { Env } from '../types.js';

const MAX_KEYS = 10;
const TEXT_MAX = 200;           // notiz, grund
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
      // Buttons: routed to handleComponent(interaction, env, ctx) once tickets exist.
      return ephemeral('Unbekannte Aktion.');
    default:
      return new Response('unknown interaction type', { status: 400 });
  }
}

// ---- commands --------------------------------------------------------------------------------

type Options = Map<string, InteractionOption['value']>;
interface CommandCall { env: Env; admin: string; opts: Options; now: number }
type CommandHandler = (c: CommandCall) => Promise<Response>;

const HANDLERS = new Map<string, CommandHandler>([
  ['key erstellen', keyCreate],
  ['key info', keyShow],
  ['key sperren', keyRevoke],
  ['lizenz info', licenceShow],
  ['lizenz geraet-zuruecksetzen', licenceResetDevice],
  ['lizenz entsperren', licenceUnrevoke],
]);

async function runCommand(interaction: Interaction, env: Env, now: number): Promise<Response> {
  const admin = actorOf(interaction)?.id;
  if (!isAdmin(interaction, env) || !admin) {
    return ephemeral(`${errorMessage('E_FORBIDDEN')} \`/key\` und \`/lizenz\` sind der Admin-Rolle vorbehalten.`);
  }
  const sub = subcommandOf(interaction);
  const handler = sub ? HANDLERS.get(`${interaction.data?.name} ${sub.name}`) : undefined;
  if (!sub || !handler) return ephemeral('Unbekannter Befehl.');
  try {
    return await handler({ env, admin, opts: sub.options, now });
  } catch (err) {
    console.error('interaction command failed:', err instanceof Error ? err.message : 'unknown error');
    return ephemeral('Interner Fehler. Bitte erneut versuchen.');
  }
}

// ---- formatting ------------------------------------------------------------------------------

const isTier = (v: unknown): v is Tier => typeof v === 'string' && Object.hasOwn(TIERS, v);
const tierLabel = (tier: string) => (isTier(tier) ? TIERS[tier].label : tier);
const when = (unixS: number) => `<t:${unixS}:f>`;
const yesNo = (b: boolean) => (b ? 'ja' : 'nein');

function expiry(expiresAt: number | null, now: number): string {
  if (expiresAt === null) return 'unbegrenzt';
  return `${when(expiresAt)} (<t:${expiresAt}:R>)${expiresAt <= now ? ', abgelaufen' : ''}`;
}

const STATUS_LABEL: Record<LicenceStatus, string> = {
  none: 'keine', active: 'aktiv', expired: 'abgelaufen', revoked: 'gesperrt', hwid_mismatch: 'anderes Gerät',
};

// ---- option parsing (the client's option constraints are not trusted) -------------------------

function keyOption(opts: Options): { key: string; hint: string } | null {
  const raw = opts.get('schluessel');
  const key = typeof raw === 'string' ? normalizeKey(raw.slice(0, 64)) : null;
  return key ? { key, hint: key.slice(-4) } : null;
}

function userOption(opts: Options): string | null {
  const v = opts.get('nutzer');
  return typeof v === 'string' && SNOWFLAKE.test(v) ? v : null;
}

// undefined: not given; null: given but invalid.
function textOption(opts: Options, name: string): string | undefined | null {
  const v = opts.get(name);
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.length > TEXT_MAX) return null;
  return v.trim() || undefined;
}

const badKey = () => ephemeral('Kein gültiger Schlüssel. Format: `XXXX-XXXX-XXXX`.');
const badUser = () => ephemeral('Kein gültiger Nutzer angegeben.');
const noLicence = (user: string) => ephemeral(`<@${user}> hat keine Lizenz.`);

// ---- /key ------------------------------------------------------------------------------------

async function keyCreate({ env, admin, opts, now }: CommandCall): Promise<Response> {
  const tier = opts.get('stufe');
  if (!isTier(tier)) {
    return ephemeral(`Unbekannte Stufe. Erlaubt: ${Object.values(TIERS).map(t => t.label).join(', ')}.`);
  }
  const count = opts.get('anzahl') ?? 1;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > MAX_KEYS) {
    return ephemeral(`Anzahl muss zwischen 1 und ${MAX_KEYS} liegen.`);
  }
  const note = textOption(opts, 'notiz');
  if (note === null) return ephemeral(`Notiz höchstens ${TEXT_MAX} Zeichen.`);

  // createKeys audits the admin id and the key hints; the plaintext keys exist only in this reply.
  const keys = await createKeys(env, { tier, count, createdBy: admin, note, now });
  return ephemeral([
    `${keys.length} Schlüssel, Stufe **${TIERS[tier].label}**:`,
    '```', ...keys, '```',
    'Die Laufzeit startet beim Einlösen. Die Schlüssel stehen nur in dieser Nachricht im Klartext.',
  ].join('\n'));
}

async function keyShow({ env, opts, now }: CommandCall): Promise<Response> {
  const k = keyOption(opts);
  if (!k) return badKey();
  const info = await keyInfo(env, k.key, now);
  if (!info) return ephemeral(`Schlüssel …${k.hint} nicht gefunden.`);

  const lines = [
    `**Schlüssel …${k.hint}**`,
    `Stufe: ${tierLabel(info.tier)}`,
    `Erzeugt: von <@${info.createdBy}>, ${when(info.createdAt)}`,
    `Schlüssel gesperrt: ${yesNo(info.revoked)}`,
  ];
  // keyInfo.expiresAt is null for both "not redeemed" and "lifetime": decide by redeemedBy.
  if (!info.redeemedBy) {
    lines.push('Einlösung: noch nicht eingelöst', 'Ablauf: Laufzeit startet beim Einlösen');
  } else {
    lines.push(`Einlösung: von <@${info.redeemedBy}>${info.redeemedAt !== null ? `, ${when(info.redeemedAt)}` : ''}`);
    const licence = await licenceInfo(env, info.redeemedBy, now);
    if (!licence) {
      lines.push('Ablauf: keine Lizenz');
    } else {
      lines.push(`Ablauf: ${expiry(licence.expiresAt, now)}`, `Lizenz: ${STATUS_LABEL[licence.status]}`);
    }
  }
  return ephemeral(lines.join('\n'));
}

async function keyRevoke({ env, admin, opts, now }: CommandCall): Promise<Response> {
  const k = keyOption(opts);
  if (!k) return badKey();
  const reason = textOption(opts, 'grund');
  if (reason === null) return ephemeral(`Grund höchstens ${TEXT_MAX} Zeichen.`);

  const result = await revokeKey(env, { rawKey: k.key, by: admin, now });
  if (result === 'unknown') return ephemeral(`Schlüssel …${k.hint} nicht gefunden.`);
  // Read after revoking: redeemed_by of a key never changes once set.
  const affected = result === 'licence' ? (await keyInfo(env, k.key, now))?.redeemedBy ?? null : null;
  await appendAuditRaw(env, admin, 'admin_key_revoke', {
    key_hint: k.hint, result, discord_id: affected, reason: reason ?? null,
  });
  if (result === 'key') return ephemeral(`Schlüssel …${k.hint} gesperrt. Er lässt sich nicht mehr einlösen.`);
  return ephemeral(
    `Schlüssel …${k.hint} war schon eingelöst. Die Lizenz von <@${affected}> ist jetzt gesperrt. ` +
    'Aufheben mit `/lizenz entsperren`.',
  );
}

// ---- /lizenz ---------------------------------------------------------------------------------

async function licenceShow({ env, opts, now }: CommandCall): Promise<Response> {
  const user = userOption(opts);
  if (!user) return badUser();
  const licence = await licenceInfo(env, user, now);
  if (!licence) return noLicence(user);
  return ephemeral([
    `**Lizenz von <@${user}>**`,
    `Stufe: ${tierLabel(licence.tier)}`,
    `Ablauf: ${expiry(licence.expiresAt, now)}`,
    `Status: ${STATUS_LABEL[licence.status]}`,
    `Gerät gebunden: ${yesNo(licence.deviceBound)}`,
    `Gerätewechsel in 30 Tagen: ${licence.resetsLast30d}`,
  ].join('\n'));
}

async function licenceResetDevice({ env, admin, opts, now }: CommandCall): Promise<Response> {
  const user = userOption(opts);
  if (!user) return badUser();
  const force = opts.get('erzwingen') === true;
  // resetDevice audits the admin id and the affected account.
  const result = await resetDevice(env, { discordId: user, by: admin, force, now });
  if (result === 'no_licence') return noLicence(user);
  if (result === 'quota') {
    return ephemeral(
      `\`E_HWID_QUOTA\`: ${errorMessage('E_HWID_QUOTA')} <@${user}> hat die Grenze für Gerätewechsel ` +
      'in 30 Tagen erreicht. Mit `erzwingen:ja` trotzdem zurücksetzen.',
    );
  }
  return ephemeral(
    `Gerätebindung von <@${user}> gelöst${force ? ' (erzwungen)' : ''}. ` +
    'Das nächste Einlösen oder Prüfen im Launcher bindet das Gerät neu.',
  );
}

async function licenceUnrevoke({ env, admin, opts, now }: CommandCall): Promise<Response> {
  const user = userOption(opts);
  if (!user) return badUser();
  if (await unrevokeLicence(env, user)) {
    await appendAuditRaw(env, admin, 'admin_licence_unrevoke', { discord_id: user });
    return ephemeral(`Sperre der Lizenz von <@${user}> aufgehoben. Die Restlaufzeit gilt wieder.`);
  }
  return (await licenceInfo(env, user, now))
    ? ephemeral(`Die Lizenz von <@${user}> ist nicht gesperrt.`)
    : noLicence(user);
}
