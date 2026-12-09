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

## Bot-Befehle und Tickets

Einmalig einzurichten, in dieser Reihenfolge. Solange die Werte leer sind, antwortet `/interactions`
mit 401 und Tickets melden „Tickets sind noch nicht eingerichtet.“.

0. **Vor dem Merge: Schema anwenden.** Jeder Push auf `master` deployt beide Worker, Staging und
   Produktion (siehe Deploy). Ab dann liest `/session/validate` die Tabelle `licences`; fehlt sie, endet
   jeder Login mit 500. Darum vor dem Merge in `worker/` ausführen:
   `npm run db:migrate:staging` und `npm run db:migrate:prod` (beide wenden `schema.sql` remote auf
   `n-launcher-staging` bzw. `n-launcher-prod` an). Das Schema ist additiv (jede Anweisung
   `IF NOT EXISTS`, nur neue Tabellen und Indizes) und für den bisherigen Code harmlos; erneutes
   Ausführen schadet nicht. Prüfen: `SELECT name FROM sqlite_master WHERE type = 'table'` listet in
   beiden Datenbanken `licence_keys`, `licences`, `tickets` und `hwid_resets`.
1. **Vars füllen.** `.dev.vars` aus `.dev.vars.example` anlegen und dort den Bot-Token eintragen
   (den Token nirgendwo sonst einfügen). Dann `node worker/scripts/register-commands.mjs --ids-only`
   ausführen. Das Skript gibt `verify_key`, die ID von `#tickets` und die ID der Rolle „Team“ aus.
   Eintragen in `wrangler.toml` (`[vars]` und `[env.prod.vars]`, gleiche Werte):
   `DISCORD_PUBLIC_KEY` = `verify_key`, `TICKET_CHANNEL_ID`, `TEAM_ROLE_ID`. Alle drei sind öffentlich;
   `--ids-only` liefert für Staging und Produktion dieselben Werte (ein Server, eine App).
2. **Deployen.** Die gefüllte `wrangler.toml` committen und nach `master` pushen. Warten, bis der
   Workers Build grün ist (Staging). Für Produktion sicherstellen, dass auch der Build des Prod-Workers
   (`npx wrangler deploy --env prod`) durchgelaufen ist. Nicht lokal mit `wrangler deploy` deployen.
   Die Schritte 3–6 setzen voraus, dass der Worker mit den neuen Routen so deployt ist.
3. **Befehle registrieren.** `node worker/scripts/register-commands.mjs`
   (Produktion: `node worker/scripts/register-commands.mjs --env prod`).
4. **Interactions Endpoint URL.** Developer Portal → General Information → Interactions Endpoint URL
   = `https://<worker-host>/interactions` → Speichern. Discord prüft die URL mit einem PING; der Worker
   muss dafür bereits mit gesetztem `DISCORD_PUBLIC_KEY` deployt sein (Schritt 2).
5. **Befehle freigeben.** Servereinstellungen → Integrationen → die App → `key` und `lizenz` für die
   Admin-Rolle erlauben. Die Befehle sind per `default_member_permissions: "0"` standardmäßig versteckt.
6. **Bot-Rechte in #tickets.** Private Threads erstellen, Nachrichten in Threads senden, Threads
   verwalten. Damit die Erwähnungen der Rollen Team und Admin die Mitglieder wirklich in den privaten
   Thread holen, entweder beide Rollen erwähnbar machen oder dem Bot „@everyone, @here und alle Rollen
   erwähnen“ geben.

## Data

| | Staging | Prod |
|---|---|---|
| D1 | `n-launcher-staging` | `n-launcher-prod` |
| KV | `n-launcher-staging-KV` | `n-launcher-prod-KV` |

IDs are in `wrangler.toml`. Schema: `schema.sql`, every statement `IF NOT EXISTS`; the first four
tables were applied to both databases on 2026-12-09. The licence and ticket tables must be applied to
both databases before that code reaches `master` (see „Bot-Befehle und Tickets“, step 0). Re-apply with
`npm run db:migrate:staging` / `db:migrate:prod`.

## Check

```
npm install
npx tsc --noEmit
npx wrangler deploy --dry-run            # staging bindings
npx wrangler deploy --dry-run --env prod # prod bindings
```
