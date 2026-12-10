// Registers /key and /license (worker/commands.json) as guild commands of the Discord app.
// Registering replaces the guild's command list, so the old /lizenz disappears with it, and
// clears the app's global commands, which only the old bot answered.
//
//   node worker/scripts/register-commands.mjs [--env prod] [--ids-only]
//
// Bot token: worker/.dev.vars (DISCORD_BOT_TOKEN). App and guild: DISCORD_CLIENT_ID and GUILD_ID
// from worker/wrangler.toml, [vars] or with --env prod [env.prod.vars].
// Prints command names and count, and the app's public verify_key for DISCORD_PUBLIC_KEY.
// --ids-only registers nothing; it lists verify_key, the #tickets channel id and the Team role id.
// The token is never printed.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDevVar, resolveChannel } from '../../discord/setup/lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKER_DIR = join(HERE, '..');
const API = 'https://discord.com/api/v10';
const COMMAND_NAMES = ['key', 'license'];

// ---- pure parts ------------------------------------------------------------------------------

// String values of one [vars] table of a wrangler.toml: [vars] for envName null, else
// [env.<envName>.vars]. Only `KEY = "value"` lines; enough for this file, not a TOML parser.
export function parseWranglerVars(text, envName = null) {
  const wanted = envName ? `env.${envName}.vars` : 'vars';
  const vars = {};
  let inTable = false;
  for (const raw of (text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const table = /^\[\[?\s*([^\]]+?)\s*\]\]?$/.exec(line);
    if (table) { inTable = !line.startsWith('[[') && table[1] === wanted; continue; }
    if (!inTable) continue;
    const kv = /^([A-Za-z0-9_]+)\s*=\s*(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/.exec(line);
    if (kv) vars[kv[1]] = kv[2] ?? kv[3];
  }
  return vars;
}

// PUT body for /applications/{app}/guilds/{guild}/commands: the commands from commands.json.
export function buildPutBody(commands) {
  if (!Array.isArray(commands) || commands.map((c) => c?.name).join(',') !== COMMAND_NAMES.join(',')) {
    throw new Error(`commands.json muss genau die Befehle ${COMMAND_NAMES.join(' und ')} enthalten.`);
  }
  return commands;
}

// #tickets with the same options setup.mjs uses, and the role named "Team".
export function pickIds({ channels, roles, ticketChannelId }) {
  return {
    ticketChannel: resolveChannel(channels, { label: '#tickets', envId: ticketChannelId, exact: ['tickets', 'ticket'], pattern: /ticket/ }),
    teamRole: roles.find((r) => /^team$/i.test(r.name)) ?? null,
  };
}

export function parseCliArgs(argv) {
  const out = { envName: null, idsOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--ids-only') out.idsOnly = true;
    else if (a === '--env' || a.startsWith('--env=')) {
      const v = a.includes('=') ? a.slice(6) : argv[++i];
      if (v !== 'prod') throw new Error(`--env kennt nur „prod“ (ohne --env: Staging), bekam „${v ?? ''}“.`);
      out.envName = v;
    } else throw new Error(`Unbekanntes Argument ${a}. Erlaubt: --env prod, --ids-only.`);
  }
  return out;
}

// ---- flow ------------------------------------------------------------------------------------

function makeApi(token, fetchImpl) {
  return async function api(method, path, body) {
    const headers = { Authorization: `Bot ${token}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetchImpl(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) {
      const text = (await res.text().catch(() => '')).slice(0, 300);
      throw new Error(`Discord: ${method} ${path} -> ${res.status} ${text}`);
    }
    return res.status === 204 ? null : res.json();
  };
}

export async function run({
  argv = process.argv.slice(2),
  fetchImpl = globalThis.fetch,
  log = console.log,
  devVarsPath = join(WORKER_DIR, '.dev.vars'),
  wranglerPath = join(WORKER_DIR, 'wrangler.toml'),
  commandsPath = join(WORKER_DIR, 'commands.json'),
} = {}) {
  const args = parseCliArgs(argv);

  if (!existsSync(devVarsPath)) {
    throw new Error('worker/.dev.vars fehlt. Lege sie nach worker/.dev.vars.example an und trage DISCORD_BOT_TOKEN ein.');
  }
  const token = readDevVar(readFileSync(devVarsPath, 'utf8'), 'DISCORD_BOT_TOKEN');
  if (!token) throw new Error('DISCORD_BOT_TOKEN fehlt in worker/.dev.vars.');

  const envLabel = args.envName ? `[env.${args.envName}.vars]` : '[vars]';
  const vars = parseWranglerVars(readFileSync(wranglerPath, 'utf8'), args.envName);
  const appId = vars.DISCORD_CLIENT_ID;
  const guildId = vars.GUILD_ID;
  if (!appId || !guildId) throw new Error(`DISCORD_CLIENT_ID oder GUILD_ID fehlt in wrangler.toml ${envLabel}.`);

  const api = makeApi(token, fetchImpl);
  const app = await api('GET', '/applications/@me');
  if (app.id !== appId) {
    throw new Error(`Der Bot-Token gehört zur App ${app.id}, wrangler.toml ${envLabel} nennt DISCORD_CLIENT_ID ${appId}. Abbruch.`);
  }

  if (args.idsOnly) {
    const [channels, roles] = await Promise.all([
      api('GET', `/guilds/${guildId}/channels`),
      api('GET', `/guilds/${guildId}/roles`),
    ]);
    const { ticketChannel, teamRole } = pickIds({ channels, roles, ticketChannelId: process.env.TICKET_CHANNEL_ID });
    log(`Werte für wrangler.toml ${envLabel}:`);
    log(`DISCORD_PUBLIC_KEY = "${app.verify_key}"`);
    log(ticketChannel.channel
      ? `TICKET_CHANNEL_ID  = "${ticketChannel.channel.id}"   # #${ticketChannel.channel.name}, ${ticketChannel.how}`
      : `TICKET_CHANNEL_ID  = ?   # #tickets ${ticketChannel.how}`);
    log(teamRole ? `TEAM_ROLE_ID       = "${teamRole.id}"   # @${teamRole.name}` : 'TEAM_ROLE_ID       = ?   # keine Rolle namens „Team“');
    return;
  }

  const commands = buildPutBody(JSON.parse(readFileSync(commandsPath, 'utf8')));
  const registered = await api('PUT', `/applications/${appId}/guilds/${guildId}/commands`, commands);
  const names = (Array.isArray(registered) ? registered : []).map((c) => `/${c.name}`);
  log(`${names.length} Befehle auf Server ${guildId} registriert: ${names.join(', ')}`);

  // Global commands are left over from the old bot (e.g. /ban, /ping): the Worker answers none
  // of them, yet Discord keeps showing them on every server. All commands live in the guild list.
  const global = await api('GET', `/applications/${appId}/commands`);
  if (Array.isArray(global) && global.length > 0) {
    await api('PUT', `/applications/${appId}/commands`, []);
    log(`${global.length} alte globale Befehle entfernt: ${global.map((c) => `/${c.name}`).join(', ')}`);
  }
  log(`DISCORD_PUBLIC_KEY (verify_key) = "${app.verify_key}"`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  run().catch((err) => { console.error(err.message); process.exit(1); });
}
