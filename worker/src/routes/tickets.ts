// Ticket entry points: POST /tickets from the launcher and the ticket buttons in Discord.
// The verify:start button (rules post) is passed on to routes/verify.ts.
import { apiError } from '../errors.js';
import { bot } from '../lib/discord-bot.js';
import { errorText } from '../lib/errors-en.js';
import { ephemeral, type Interaction } from '../lib/interactions.js';
import { getUser } from '../lib/session.js';
import {
  CLOSE_BUTTON_ID, closeTicket, DAILY_MAX, openTicket, ticketsConfigured,
  type CloseResult, type OpenResult, type TicketKind,
} from '../lib/tickets.js';
import type { Env } from '../types.js';
import { authenticate, currentMember } from './session.js';
import { handleVerifyStart, VERIFY_START_ID } from './verify.js';

const nowS = () => Math.floor(Date.now() / 1000);

// ---- POST /tickets ---------------------------------------------------------------------------

// Authorization: Bearer <sessionToken>. Always a licence ticket; the thread name uses users.username.
// Response { ok: true, url }: the new thread, or the open licence ticket's thread.
export async function handleTicketRequest(request: Request, env: Env): Promise<Response> {
  const auth = await authenticate(request, env, 'ticket_hwid_mismatch');
  if (!auth.ok) return auth.response;
  const { session } = auth;

  // Non-members cannot be added to a ticket thread; refusing them here keeps the bot from
  // creating and deleting threads in a loop (Discord bans bots that make many failed calls).
  const member = await currentMember(env, session);
  if (member === 'gone') return apiError('E_TOKEN_EXPIRED', 'Session expired — please log in again');
  if (!member) return apiError('E_GUILD_MISSING', 'Join the Discord server first');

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

// Labels are English; the custom_ids stay as they are, because posted messages carry them.
const KIND_CHOICE = [{
  type: 1,
  components: [
    { type: 2, style: 1, label: 'Buy a license', custom_id: 'ticket:new:lizenz' },
    { type: 2, style: 2, label: 'Support', custom_id: 'ticket:new:support' },
  ],
}];

const CLOSE_TEXT: Record<CloseResult, string> = {
  closed: 'Ticket closed.',
  forbidden: "You don't have permission to close this ticket.",
  unknown: 'Ticket not found.',
};

const FAILED = "That didn't work. Please try again in a few minutes.";

function openText(result: OpenResult): string {
  if (result.ok) return result.created ? `Your ticket is open: ${result.url}` : `You already have an open ticket: ${result.url}`;
  if (result.code === 'E_RATE_LIMIT') {
    return `${errorText('E_RATE_LIMIT')} You can open at most ${DAILY_MAX} new tickets per day. Please try again tomorrow.`;
  }
  return "Your ticket couldn't be created. Please try again in a few minutes.";
}

// Button clicks (interaction type 3). All replies are ephemeral.
export async function handleComponent(interaction: Interaction, env: Env, ctx: ExecutionContext): Promise<Response> {
  const id = interaction.data?.custom_id ?? '';
  if (id === VERIFY_START_ID) return handleVerifyStart(interaction, env);
  if (id !== 'ticket:open' && id !== CLOSE_BUTTON_ID && !NEW_TICKET.has(id)) return ephemeral('Unknown action.');

  const user = interaction.member?.user;
  if (!user?.id || !interaction.token) return ephemeral('Tickets only work on the server.');

  if (id === 'ticket:open') return ephemeral('What do you need help with?', KIND_CHOICE);

  const kind = NEW_TICKET.get(id);
  if (kind) {
    if (!ticketsConfigured(env)) return ephemeral('Tickets are not set up yet. Please ping an admin.');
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
