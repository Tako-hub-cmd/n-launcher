// Ticket entry points: POST /tickets from the launcher and the ticket buttons in Discord.
import { apiError } from '../errors.js';
import { bot } from '../lib/discord-bot.js';
import { ephemeral, errorMessage, type Interaction } from '../lib/interactions.js';
import { checkRateLimit } from '../lib/kv.js';
import { getSession, getUser, tokenHashOf } from '../lib/session.js';
import {
  CLOSE_BUTTON_ID, closeTicket, DAILY_MAX, openTicket, ticketsConfigured,
  type CloseResult, type OpenResult, type TicketKind,
} from '../lib/tickets.js';
import type { Env } from '../types.js';
import { clientIp, extractBearer } from './session.js';

const nowS = () => Math.floor(Date.now() / 1000);

// ---- POST /tickets ---------------------------------------------------------------------------

// Authorization: Bearer <sessionToken>. Always a licence ticket; the thread name uses users.username.
// Response { ok: true, url }: the new thread, or the open licence ticket's thread.
export async function handleTicketRequest(request: Request, env: Env): Promise<Response> {
  const token = extractBearer(request);
  if (!token) return apiError('E_AUTH_CODE', 'Authorization: Bearer <token> required');

  const session = await getSession(env, token);
  if (!session) return apiError('E_TOKEN_EXPIRED', 'Session expired — please log in again');

  const allowed = await checkRateLimit(env, await tokenHashOf(token), clientIp(request));
  if (!allowed) return apiError('E_RATE_LIMIT', 'Too many requests — slow down');

  const user = await getUser(env, session.discord_id);
  const result = await openTicket(env, {
    discordId: session.discord_id, username: user?.username ?? '', kind: 'lizenz', source: 'launcher', now: nowS(),
  });
  if (!result.ok) {
    return apiError(result.code, result.code === 'E_RATE_LIMIT'
      ? `At most ${DAILY_MAX} new tickets per day`
      : 'Ticket could not be opened');
  }
  return Response.json({ ok: true, url: result.url });
}

// ---- buttons ---------------------------------------------------------------------------------

const NEW_TICKET = new Map<string, TicketKind>([
  ['ticket:new:lizenz', 'lizenz'],
  ['ticket:new:support', 'support'],
]);

const KIND_CHOICE = [{
  type: 1,
  components: [
    { type: 2, style: 1, label: 'Lizenz kaufen', custom_id: 'ticket:new:lizenz' },
    { type: 2, style: 2, label: 'Support', custom_id: 'ticket:new:support' },
  ],
}];

const CLOSE_TEXT: Record<CloseResult, string> = {
  closed: 'Ticket geschlossen.',
  forbidden: 'Keine Berechtigung.',
  unknown: 'Ticket nicht gefunden.',
};

const FAILED = 'Das hat nicht geklappt. Bitte in ein paar Minuten erneut versuchen.';

function openText(result: OpenResult): string {
  if (result.ok) return result.created ? `Dein Ticket ist offen: ${result.url}` : `Du hast schon ein offenes Ticket: ${result.url}`;
  if (result.code === 'E_RATE_LIMIT') {
    return `${errorMessage('E_RATE_LIMIT')} Höchstens ${DAILY_MAX} neue Tickets am Tag. Versuche es morgen erneut.`;
  }
  return 'Ticket konnte nicht angelegt werden. Bitte in ein paar Minuten erneut versuchen.';
}

// Button clicks (interaction type 3). All replies are ephemeral.
export async function handleComponent(interaction: Interaction, env: Env, ctx: ExecutionContext): Promise<Response> {
  const id = interaction.data?.custom_id ?? '';
  if (id !== 'ticket:open' && id !== CLOSE_BUTTON_ID && !NEW_TICKET.has(id)) return ephemeral('Unbekannte Aktion.');

  const user = interaction.member?.user;
  if (!user?.id || !interaction.token) return ephemeral('Tickets gibt es nur auf dem Server.');

  if (id === 'ticket:open') return ephemeral('Worum geht es?', KIND_CHOICE);

  const kind = NEW_TICKET.get(id);
  if (kind) {
    if (!ticketsConfigured(env)) return ephemeral('Tickets sind noch nicht eingerichtet. Melde dich bei einem Admin.');
    return deferred(env, ctx, interaction.token, async () => openText(await openTicket(env, {
      discordId: user.id, username: user.username ?? '', kind, source: 'discord', now: nowS(),
    })));
  }

  // ticket:close, clicked inside the ticket thread.
  const threadId = interaction.channel_id;
  if (!threadId) return ephemeral(CLOSE_TEXT.unknown);
  const roles = interaction.member?.roles;
  return deferred(env, ctx, interaction.token, async () => CLOSE_TEXT[await closeTicket(env, {
    threadId, actorId: user.id, actorRoles: Array.isArray(roles) ? roles : [], now: nowS(),
  })]);
}

// Answers at once with "thinking…" (type 5, ephemeral) and does the work in ctx.waitUntil, then
// replaces the reply with its text. Nothing escapes as an unhandled rejection; logs never contain
// the interaction token.
function deferred(env: Env, ctx: ExecutionContext, token: string, work: () => Promise<string>): Response {
  ctx.waitUntil((async () => {
    let content: string;
    try {
      content = await work();
    } catch (err) {
      console.error(`ticket button failed (${err instanceof Error ? err.name : 'unknown error'})`);
      content = FAILED;
    }
    try {
      const res = await bot(env, 'PATCH', `/webhooks/${env.DISCORD_CLIENT_ID}/${token}/messages/@original`, {
        content, allowed_mentions: { parse: [] },
      });
      if (res.status !== 200) console.error(`ticket reply edit failed (${res.status})`);
    } catch (err) {
      console.error(`ticket reply edit failed (${err instanceof Error ? err.name : 'unknown error'})`);
    }
  })());
  return Response.json({ type: 5, data: { flags: 64 } });
}
