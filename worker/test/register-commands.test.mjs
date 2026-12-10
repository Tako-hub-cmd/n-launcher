// worker/scripts/register-commands.mjs: pure parts and the run flow against a stubbed fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseWranglerVars, buildPutBody, pickIds, run,
} from '../scripts/register-commands.mjs';

const WORKER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const COMMANDS = JSON.parse(readFileSync(join(WORKER_DIR, 'commands.json'), 'utf8'));
const TOKEN = 'Bot.Secret.Token-do-not-print';

const TOML = `
name = "n-launcher-api-staging"

# comment
[vars]
DISCORD_CLIENT_ID  = "app-staging"
GUILD_ID           = "guild-1"   # trailing comment
ADMIN_ROLE_ID      = 'admin-1'

[[d1_databases]]
binding       = "DB"
database_id   = "x"

[env.prod]
name = "n-launcher-api-prod"

[env.prod.vars]
DISCORD_CLIENT_ID  = "app-prod"
GUILD_ID           = "guild-2"

[[env.prod.d1_databases]]
binding = "DB"
`;

test('parseWranglerVars reads [vars] and [env.prod.vars] only', () => {
  assert.deepEqual(parseWranglerVars(TOML), { DISCORD_CLIENT_ID: 'app-staging', GUILD_ID: 'guild-1', ADMIN_ROLE_ID: 'admin-1' });
  assert.deepEqual(parseWranglerVars(TOML, 'prod'), { DISCORD_CLIENT_ID: 'app-prod', GUILD_ID: 'guild-2' });
  assert.deepEqual(parseWranglerVars(TOML, 'dev'), {});
});

test('parseWranglerVars on the real wrangler.toml finds app and guild for both environments', () => {
  const text = readFileSync(join(WORKER_DIR, 'wrangler.toml'), 'utf8');
  for (const envName of [null, 'prod']) {
    const v = parseWranglerVars(text, envName);
    assert.match(v.DISCORD_CLIENT_ID, /^\d+$/);
    assert.match(v.GUILD_ID, /^\d+$/);
  }
});

test('buildPutBody passes the commands through and rejects anything that is not key + license', () => {
  assert.deepEqual(buildPutBody(COMMANDS), COMMANDS);
  assert.deepEqual(COMMANDS.map(c => c.name), ['key', 'license']);
  assert.throws(() => buildPutBody({}), /commands\.json/);
  assert.throws(() => buildPutBody([]), /commands\.json/);
  // The old German command name is refused.
  assert.throws(() => buildPutBody([{ name: 'key' }, { name: 'lizenz' }]), /commands\.json/);
});

test('pickIds: #tickets via resolveChannel and the role named Team', () => {
  const channels = [
    { id: 'c1', name: 'faq', type: 0, position: 1 },
    { id: 'c2', name: 'tickets', type: 0, position: 2 },
    { id: 'c3', name: 'ticket-archiv', type: 4, position: 3 },
  ];
  const roles = [{ id: 'r1', name: 'Admin' }, { id: 'r2', name: 'team' }, { id: 'r3', name: 'Team-Lead' }];
  const ids = pickIds({ channels, roles });
  assert.equal(ids.ticketChannel.channel.id, 'c2');
  assert.equal(ids.teamRole.id, 'r2');
  const byEnv = pickIds({ channels, roles, ticketChannelId: 'c2' });
  assert.equal(byEnv.ticketChannel.channel.id, 'c2');
  const none = pickIds({ channels: [], roles: [{ id: 'r3', name: 'Team-Lead' }] });
  assert.equal(none.ticketChannel.channel, null);
  assert.equal(none.teamRole, null);
});

function files({ devVars = `DISCORD_BOT_TOKEN=${TOKEN}\n`, toml = TOML } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nl-reg-'));
  const devVarsPath = join(dir, '.dev.vars');
  if (devVars !== null) writeFileSync(devVarsPath, devVars);
  const wranglerPath = join(dir, 'wrangler.toml');
  writeFileSync(wranglerPath, toml);
  return { devVarsPath, wranglerPath, commandsPath: join(WORKER_DIR, 'commands.json') };
}

function fakeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const path = url.replace('https://discord.com/api/v10', '');
    calls.push({ method, path, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    const handler = routes[`${method} ${path}`];
    if (!handler) return new Response(JSON.stringify({ message: 'nope' }), { status: 404 });
    const { status = 200, json } = handler(calls.at(-1));
    return new Response(JSON.stringify(json), { status, headers: { 'Content-Type': 'application/json' } });
  };
  return { calls, fetchImpl };
}

const APP = { id: 'app-staging', verify_key: 'ab'.repeat(32) };

test('run registers commands for the staging guild and prints only names, count and verify_key', async () => {
  const f = fakeFetch({
    'GET /applications/@me': () => ({ json: APP }),
    'PUT /applications/app-staging/guilds/guild-1/commands': (c) => ({ json: c.body.map((x, i) => ({ id: `id${i}`, ...x })) }),
    'GET /applications/app-staging/commands': () => ({ json: [] }),
  });
  const out = [];
  await run({ argv: [], fetchImpl: f.fetchImpl, log: (s) => out.push(s), ...files() });
  const put = f.calls.find(c => c.method === 'PUT');
  assert.deepEqual(put.body, COMMANDS);
  assert.ok(!f.calls.some(c => c.method === 'PUT' && c.path === '/applications/app-staging/commands'),
    'no global overwrite when there is nothing to remove');
  assert.equal(put.headers.Authorization, `Bot ${TOKEN}`);
  const text = out.join('\n');
  assert.match(text, /\/key/);
  assert.match(text, /\/license/);
  assert.match(text, /2 Befehle/);
  assert.match(text, new RegExp(APP.verify_key));
  assert.ok(!text.includes(TOKEN), 'token never printed');
  assert.ok(!text.includes('create') && !text.includes('reset-device'), 'no option details');
});

test('run --env prod uses [env.prod.vars]', async () => {
  const f = fakeFetch({
    'GET /applications/@me': () => ({ json: { ...APP, id: 'app-prod' } }),
    'PUT /applications/app-prod/guilds/guild-2/commands': (c) => ({ json: c.body }),
    'GET /applications/app-prod/commands': () => ({ json: [] }),
  });
  await run({ argv: ['--env', 'prod'], fetchImpl: f.fetchImpl, log: () => {}, ...files() });
  assert.ok(f.calls.some(c => c.method === 'PUT' && c.path === '/applications/app-prod/guilds/guild-2/commands'));
});

test('run removes leftover global commands of the old bot and names them', async () => {
  const f = fakeFetch({
    'GET /applications/@me': () => ({ json: APP }),
    'PUT /applications/app-staging/guilds/guild-1/commands': (c) => ({ json: c.body }),
    'GET /applications/app-staging/commands': () => ({ json: [{ id: '1', name: 'ban' }, { id: '2', name: 'ping' }] }),
    'PUT /applications/app-staging/commands': (c) => ({ json: c.body }),
  });
  const out = [];
  await run({ argv: [], fetchImpl: f.fetchImpl, log: (s) => out.push(s), ...files() });
  const wipe = f.calls.find(c => c.method === 'PUT' && c.path === '/applications/app-staging/commands');
  assert.deepEqual(wipe.body, []);
  // The guild list is written first, so a failure here never leaves the server without /key.
  assert.ok(f.calls.indexOf(wipe) > f.calls.findIndex(c => c.path.endsWith('/guilds/guild-1/commands')));
  assert.match(out.join('\n'), /2 alte globale Befehle entfernt: \/ban, \/ping/);
});

test('run --ids-only registers nothing and lists verify_key, #tickets and Team', async () => {
  const f = fakeFetch({
    'GET /applications/@me': () => ({ json: APP }),
    'GET /guilds/guild-1/channels': () => ({ json: [{ id: '900', name: 'tickets', type: 0, position: 1 }] }),
    'GET /guilds/guild-1/roles': () => ({ json: [{ id: '700', name: 'Team' }, { id: '701', name: 'Admin' }] }),
  });
  const out = [];
  await run({ argv: ['--ids-only'], fetchImpl: f.fetchImpl, log: (s) => out.push(s), ...files() });
  assert.ok(!f.calls.some(c => c.method === 'PUT'));
  const text = out.join('\n');
  assert.match(text, new RegExp(`DISCORD_PUBLIC_KEY\\s*=\\s*"?${APP.verify_key}`));
  assert.match(text, /TICKET_CHANNEL_ID\s*=\s*"?900/);
  assert.match(text, /TEAM_ROLE_ID\s*=\s*"?700/);
  assert.ok(!text.includes(TOKEN));
});

test('run stops with a German message when worker/.dev.vars or the token is missing', async () => {
  const f = fakeFetch({});
  await assert.rejects(run({ argv: [], fetchImpl: f.fetchImpl, log: () => {}, ...files({ devVars: null }) }),
    /\.dev\.vars fehlt/);
  await assert.rejects(run({ argv: [], fetchImpl: f.fetchImpl, log: () => {}, ...files({ devVars: 'OTHER=1\n' }) }),
    /DISCORD_BOT_TOKEN fehlt/);
  assert.equal(f.calls.length, 0);
});

test('run stops when the token belongs to another application, without registering', async () => {
  const f = fakeFetch({ 'GET /applications/@me': () => ({ json: { ...APP, id: 'someone-else' } }) });
  await assert.rejects(run({ argv: [], fetchImpl: f.fetchImpl, log: () => {}, ...files() }), /DISCORD_CLIENT_ID/);
  assert.ok(!f.calls.some(c => c.method === 'PUT'));
});

test('run reports a Discord error without the token', async () => {
  const f = fakeFetch({
    'GET /applications/@me': () => ({ json: APP }),
    'PUT /applications/app-staging/guilds/guild-1/commands': () => ({ status: 403, json: { message: 'Missing Access' } }),
  });
  await assert.rejects(run({ argv: [], fetchImpl: f.fetchImpl, log: () => {}, ...files() }), (err) => {
    assert.match(err.message, /403/);
    assert.ok(!err.message.includes(TOKEN));
    return true;
  });
});

test('run rejects unknown arguments', async () => {
  await assert.rejects(run({ argv: ['--env', 'staging2'], fetchImpl: fakeFetch({}).fetchImpl, log: () => {}, ...files() }), /--env/);
  await assert.rejects(run({ argv: ['--bogus'], fetchImpl: fakeFetch({}).fetchImpl, log: () => {}, ...files() }), /--bogus/);
});
