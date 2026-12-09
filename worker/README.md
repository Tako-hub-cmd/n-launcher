# n-launcher API Worker

Discord OAuth (PKCE), sessions, licence validation. Cloudflare Workers + D1 + KV.

## Deploy

Cloudflare builds and deploys from GitHub (Workers Builds). Nobody deploys from a laptop.

| Worker | Branch | Path | Deploy command |
|---|---|---|---|
| `n-launcher-api-staging` | `master` | `/worker` | `npx wrangler deploy` |
| `n-launcher-api-prod` | `master` | `/worker` | `npx wrangler deploy --env prod` |

Build command empty, preview builds off. Every push to `master` deploys.
Staging is the top-level config in `wrangler.toml`; prod is `[env.prod]`. There is no `--env staging`.

## Secrets

Set per Worker in the dashboard (Settings → Variables and Secrets, type **Secret**) or with
`npx wrangler secret put <NAME> [--env prod]`. Cloudflare never shows the value again.

| Name | Source |
|---|---|
| `DISCORD_BOT_TOKEN` | Discord Developer Portal → Bot → Reset Token |
| `DISCORD_CLIENT_SECRET` | Discord Developer Portal → OAuth2 → Client Secret |

Locally, copy `.dev.vars.example` to `.dev.vars` (git-ignored). `wrangler dev` and
`discord/setup/setup.mjs` read it.

## Data

| | Staging | Prod |
|---|---|---|
| D1 | `n-launcher-staging` | `n-launcher-prod` |
| KV | `n-launcher-staging-KV` | `n-launcher-prod-KV` |

IDs are in `wrangler.toml`. Schema: `schema.sql`, every statement `IF NOT EXISTS`; applied to both
databases on 2026-12-09. Re-apply with `npm run db:migrate:staging` / `db:migrate:prod`.

## Check

```
npm install
npx tsc --noEmit
npx wrangler deploy --dry-run            # staging bindings
npx wrangler deploy --dry-run --env prod # prod bindings
```
