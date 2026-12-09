# Lizenzschlüssel und Tickets – Bauplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Ziel:** Admins erzeugen Lizenzschlüssel per Slash-Befehl, Käufer öffnen Tickets per Knopf (Discord oder Launcher) und lösen Schlüssel im Launcher gegen den Worker ein.

**Architektur:** Alles läuft im vorhandenen Cloudflare-Worker `worker/`. Discord schickt Befehle und Knopfdrücke als signierte HTTP-Interaktionen an `POST /interactions`; Threads und Nachrichten legt der Worker per Discord-REST mit dem Bot-Token an. Schlüssel, Lizenzen und Tickets liegen in D1. Der Launcher ruft `/licence/redeem`, `/tickets` und das erweiterte `/session/validate`.

**Tech-Stack:** Cloudflare Workers (TypeScript, D1, KV), Discord API v10 (Interactions, REST), Electron-Launcher (TypeScript, esbuild), Tests mit `node:test`, D1-Ersatz über `node:sqlite`.

**Spec:** `docs/superpowers/specs/2026-12-09-lizenzen-und-tickets-design.md`. Lies sie vor jeder Aufgabe; dieser Plan begründet nichts neu, was dort steht.

## Globale Vorgaben

- Schlüsselmuster: `^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$`. Erzeugungs-Alphabet: `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`.
- Stufen-IDs, Labels und Dauern:
  - `1d` „1 Tag“ 86 400 s
  - `3d` „3 Tage“ 259 200 s
  - `1w` „1 Woche“ 604 800 s
  - `1m` „1 Monat“ 2 592 000 s
  - `lifetime` „Lifetime“ (kein Ablauf, `expires_at = NULL`)
- Rangfolge der Stufen: `1d < 3d < 1w < 1m < lifetime`.
- Grenzen:
  - 5 fehlgeschlagene Einlöseversuche je Konto in 600 s;
  - 3 neue Tickets je Konto und Tag;
  - 2 Gerätewechsel je Konto in 30 Tagen;
  - 1–10 Schlüssel je `/key erstellen`.
- Fehlercodes nur aus `loader/api/contract.json`. Benutzt werden:
  - `E_LICENCE_INVALID`, `E_LICENCE_EXPIRED`, `E_LICENCE_REVOKED`;
  - `E_HWID_MISMATCH`, `E_HWID_QUOTA`;
  - `E_RATE_LIMIT`, `E_FORBIDDEN`, `E_TOKEN_EXPIRED`.

  Kein neuer Code ohne Eintrag in `contract.json` **und** `src/main/errors.ts`.
- Kein Schlüssel im Klartext in D1, KV oder `audit_log`; gespeichert werden nur `key_hash` (SHA-256 hex) und `key_hint` (letzte 4 Zeichen).
- Alle Bot-Antworten auf Befehle sind ephemer (`flags: 64`). Texte deutsch, kurz, im Ton von `discord/setup/content.mjs`.
- Admin = `member.roles` enthält `ADMIN_ROLE_ID`. Team = `TEAM_ROLE_ID`. Die Prüfung läuft serverseitig bei jeder Interaktion.
- Secrets nur aus `env` bzw. lokal aus `worker/.dev.vars` (über `readDevVar` aus `discord/setup/lib.mjs`). Nie ausgeben, nie loggen.
- Commits enden mit `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Keine Modell-IDs in Repo-Dateien.
- Tests laufen vom Repo-Wurzelverzeichnis: `node --test worker/test/ test/ discord/`.

## Review-Schwerpunkte

1. **Schlüssel klein, mit Leerzeichen oder ohne Bindestriche eingegeben**
   (`abcd efgh jkmn`, `ABCDEFGHJKMN`): Er wird normalisiert und angenommen. Wer kein
   gültiges Muster ergibt, bekommt `E_LICENCE_INVALID`. Test in Aufgabe 2.
2. **Einlösen auf fremdem Gerät oder mit gesperrtem Konto:** Der Fehler kommt, und der
   Schlüssel bleibt **unverbraucht**, also später noch einlösbar. Test in Aufgabe 2.
3. **Doppelklick auf „Ticket öffnen“ oder zwei gleichzeitige Launcher-Anfragen:** Es
   entsteht genau ein Thread. Test in Aufgabe 5.
4. **Ein Team-Mitglied löscht den Ticket-Thread von Hand:** Der Nutzer kann trotzdem ein
   neues Ticket öffnen; der verwaiste Datensatz wird geschlossen. Test in Aufgabe 5.
5. **Befehl ohne `member`**, zum Beispiel aus einer Direktnachricht: freundliche
   Ablehnung statt Absturz (Antwort mit Status 200, ephemer). Test in Aufgabe 4.

---

### Task 1: Test-Gerüst für den Worker und neue Tabellen

**Dateien:**
- Erstellen: `worker/test/harness.mjs`, `worker/test/schema.test.mjs`
- Ändern: `worker/schema.sql` (anhängen), `worker/src/index.ts` (Signatur `fetch(request, env, ctx)`), `package.json` (Wurzel, Skript `test`)

**Schnittstellen:**
- Liefert (`worker/test/harness.mjs`):
  - `loadModule(relPath: string): Promise<module>`. Bündelt `worker/<relPath>` mit esbuild (aus dem Wurzel-`node_modules`, `platform: 'neutral'`, `format: 'esm'`, JSON-Imports erlaubt) in ein Temp-Verzeichnis, importiert es und cached je Pfad.
  - `createEnv(overrides?): Env`. Enthält:
    - `DB`: der D1-Ersatz, `schema.sql` frisch angewendet;
    - `KV`: Map-basiert, `get`/`put`/`delete`; `expirationTtl` wird gegen eine eigene Uhr geprüft, die `env.KV.__advance(seconds)` vorstellt;
    - Vars: `GUILD_ID '1560633581502599311'`, `ADMIN_ROLE_ID 'admin-role'`, `TEAM_ROLE_ID 'team-role'`, `TICKET_CHANNEL_ID 'tickets-chan'`, `DISCORD_CLIENT_ID 'app-id'`, `DISCORD_INVITE 'u9a7gHQYnH'`;
    - Secrets: `DISCORD_BOT_TOKEN 'bot-test'`, `DISCORD_PUBLIC_KEY` (Hex eines Test-Ed25519-Schlüssels).
  - `createCtx(): { waitUntil(p), passThroughOnException(), flush(): Promise<void> }`.
  - `stubDiscord(handler: (method, path, body) => {status, json}): { calls, restore() }`. Ersetzt `globalThis.fetch` für `https://discord.com/api/v10/*`; alle anderen URLs werfen einen Fehler.
  - `testKeyPair(): Promise<{ publicHex, sign(timestamp: string, body: string): Promise<string /*hex*/> }>`.
- D1-Ersatz auf `node:sqlite` (`DatabaseSync(':memory:')`):
  - `prepare(sql).bind(...a)`, darauf `.first(col?)`, `.all()` → `{ results }` und `.run()` → `{ meta: { changes, last_row_id } }`;
  - `batch(stmts)` läuft in `BEGIN … COMMIT` (bei Fehler `ROLLBACK`);
  - `exec(sql)`;
  - Booleans werden zu 0/1, `undefined` ist ein Fehler.

- [ ] **Schritt 1: Fehlschlagenden Test schreiben** (`worker/test/schema.test.mjs`)
  - `test('schema creates licence tables')`: `createEnv()`. `sqlite_master` enthält `licence_keys`, `licences`, `tickets`, `hwid_resets`, `users`, `sessions`.
  - `test('one open ticket per user and kind')`: Zwei `INSERT INTO tickets (discord_id, kind, source, created_at)` mit gleichem `discord_id`/`kind` und `closed_at IS NULL` → der zweite wirft. Nach `UPDATE … SET closed_at = 1` geht ein dritter durch.
  - `test('batch rolls back on error')`: ein Batch aus gültigem INSERT und ungültigem SQL → keine Zeile geschrieben.
- [ ] **Schritt 2: Ausführen, Fehlschlag sehen**
  Ausführen: `node --test worker/test/`. Erwartet: FAIL (Tabellen fehlen).
- [ ] **Schritt 3: Tabellen an `worker/schema.sql` anhängen**
  Alles `IF NOT EXISTS`; die Spalten wie in der Spec. Abweichungen von der Spec, als Entscheidung des Bauenden:
  - `tickets` bekommt `id INTEGER PRIMARY KEY AUTOINCREMENT` und `thread_id TEXT UNIQUE` (darf NULL sein, solange der Thread angelegt wird).
  - Dazu `CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_open ON tickets(discord_id, kind) WHERE closed_at IS NULL`. Das schützt vor Doppel-Tickets.
  - `hwid_resets` mit Index auf `(discord_id, created_at)`.

  Die Kopfzeile „Applied … on 2026-12-09“ ergänzen: Die neuen Tabellen kommen beim Rollout dazu (Aufgabe 9).
- [ ] **Schritt 4: `worker/src/index.ts`**: `fetch(request: Request, env: Env, ctx: ExecutionContext)`. `ctx` wird an spätere Routen durchgereicht, das Verhalten ist sonst unverändert.
- [ ] **Schritt 5: Wurzel-`package.json`**: `"test": "node --test worker/test/ test/ discord/"`.
- [ ] **Schritt 6: Ausführen**: `node --test worker/test/` → PASS; `cd worker && npx tsc --noEmit` → keine Fehler.
- [ ] **Schritt 7: Commit** `worker: test harness on node:sqlite, licence and ticket tables`

### Task 2: Lizenz-Kern

**Dateien:**
- Erstellen: `worker/src/lib/licence.ts`, `worker/test/licence.test.mjs`
- Ändern: `worker/src/types.ts` (Zeilentypen `LicenceKeyRow`, `LicenceRow`)

**Schnittstellen:**
- Verwendet: `sha256hex` aus `worker/src/lib/crypto.ts`; Harness aus Aufgabe 1.
- Liefert (`worker/src/lib/licence.ts`):
  - `export type Tier = '1d'|'3d'|'1w'|'1m'|'lifetime'`; `export const TIERS: Record<Tier, { label: string; seconds: number | null; rank: number }>`
  - `export type LicenceStatus = 'none'|'active'|'expired'|'revoked'|'hwid_mismatch'`
  - `generateKey(): string`
  - `normalizeKey(raw: string): string | null`. Großbuchstaben, Leerzeichen und Bindestriche entfernen; genau 12 Zeichen `[A-Z0-9]` → `XXXX-XXXX-XXXX`; sonst `null`.
  - `createKeys(env, { tier: Tier; count: number; createdBy: string; note?: string; now: number }): Promise<string[]>`. Gibt die Klartext-Schlüssel nur zurück, sie werden nirgends gespeichert.
  - `redeemKey(env, { discordId: string; rawKey: string; hwid: string; now: number }): Promise<{ ok: true; tier: Tier; expiresAt: number | null } | { ok: false; code: string }>`
  - `licenceState(env, { discordId: string; hwid: string; now: number }): Promise<{ status: LicenceStatus; tier: Tier | null; expiresAt: number | null }>`. Bindet `hwid`, wenn die Lizenz aktiv ist und kein Gerät gebunden ist.
  - `keyInfo(env, rawKey: string, now: number)`: `{ tier, createdBy, createdAt, redeemedBy, redeemedAt, revoked, expiresAt } | null`
  - `revokeKey(env, { rawKey: string; by: string; now: number }): Promise<'key' | 'licence' | 'unknown'>`
  - `licenceInfo(env, discordId: string, now: number)`: `{ tier, expiresAt, status, deviceBound: boolean, resetsLast30d: number } | null`
  - `unrevokeLicence(env, discordId: string): Promise<boolean>`
  - `resetDevice(env, { discordId: string; by: string; force: boolean; now: number }): Promise<'reset' | 'quota' | 'no_licence'>`

- [ ] **Schritt 1: Fehlschlagende Tests** (`worker/test/licence.test.mjs`, `now` immer explizit):
  - `generateKey matches pattern and alphabet` (1 000 Stück): Muster passt; keine Zeichen aus `01IO`; alle verschieden.
  - `normalizeKey`: `'abcd efgh jkmn'` → `'ABCD-EFGH-JKMN'`; `'ABCDEFGHJKMN'` → `'ABCD-EFGH-JKMN'`; `'ABC-DEF'` → `null`; `'ABCD-EFGH-JKM!'` → `null`.
  - `createKeys stores only hash and hint`: Keine Zeile in `licence_keys` enthält den Klartext in irgendeiner Spalte; `key_hint` = letzte 4 Zeichen.
  - `redeem starts runtime at redemption`: Schlüssel `1w` bei `now=1000` erzeugt, bei `now=5000` eingelöst → `expiresAt = 5000 + 604800`.
  - `redeem extends active licence`: `1w` bei `t0`, dann `1d` bei `t0+100` → `expiresAt = t0 + 604800 + 86400`; `tier` bleibt `1w`.
  - `redeem after expiry restarts and takes new tier`: `1m` abgelaufen, dann `1d` → `expiresAt = now + 86400`, `tier = '1d'`.
  - `lifetime stays lifetime`: `lifetime`, dann `1w` → `expiresAt === null`, `tier === 'lifetime'`.
  - `same key twice → E_LICENCE_INVALID`; `unknown key → E_LICENCE_INVALID`.
  - `concurrent redeem of one key`: `Promise.all` zweier `redeemKey` (verschiedene Konten) → genau ein `ok`.
  - **(Review-Schwerpunkt 2)** `foreign device keeps key unspent`: Konto A löst auf Gerät H1 ein; zweiter Schlüssel auf H2 → `E_HWID_MISMATCH`, und `keyInfo` zeigt den zweiten Schlüssel uneingelöst. Dasselbe mit gesperrter Lizenz → `E_LICENCE_REVOKED`, Schlüssel unverbraucht.
  - `revoked key → E_LICENCE_REVOKED`; `revokeKey` auf einen eingelösten Schlüssel → `'licence'`, danach `licenceState.status === 'revoked'`; `unrevokeLicence` → `active`.
  - `licenceState`: `none` ohne Zeile; `expired` nach Ablauf; `hwid_mismatch` bei fremdem Gerät; nach `resetDevice` bindet der nächste `licenceState` das neue Gerät.
  - `resetDevice quota`: zwei Resets → `'reset'`, der dritte innerhalb von 30 Tagen → `'quota'`, mit `force: true` → `'reset'`; nach 30 Tagen wieder `'reset'`.
- [ ] **Schritt 2: Ausführen** `node --test worker/test/licence.test.mjs` → FAIL (Modul fehlt).
- [ ] **Schritt 3: `worker/src/lib/licence.ts` umsetzen.** Festgelegt:
  - Zufall aus `crypto.getRandomValues`, gleichverteilt über das Alphabet: 32 Zeichen, daher `byte & 31`.
  - `redeemKey` liest erst die Lizenz des Kontos (gesperrt → `E_LICENCE_REVOKED`, fremdes `hwid` → `E_HWID_MISMATCH`, **ohne** den Schlüssel anzufassen).
  - Danach schreibt **ein** `env.DB.batch` zwei Anweisungen:
    1. `UPDATE licence_keys SET redeemed_by=?, redeemed_at=? WHERE key_hash=? AND redeemed_by IS NULL AND revoked_at IS NULL`;
    2. Upsert in `licences` mit `… WHERE changes() = 1`. Er läuft nur, wenn Anweisung 1 genau eine Zeile traf.

    Ablauf und Stufe rechnet der Upsert **in SQL** aus den aktuellen Spaltenwerten (Regeln der Spec). So gehen auch zwei gleichzeitig eingelöste Schlüssel desselben Kontos nicht verloren.
  - War `changes` der ersten Anweisung 0: neu lesen und `E_LICENCE_INVALID` bzw. `E_LICENCE_REVOKED` melden.
  - Jedes Einlösen kommt mit `key_hint` in `audit_log` (`appendAudit` braucht einen `Request`; dafür eine Variante `appendAuditRaw(env, discordId, action, meta)` in `lib/session.ts` ergänzen).
- [ ] **Schritt 4: Ausführen** → PASS; `npx tsc --noEmit` im `worker` → ok.
- [ ] **Schritt 5: Gegenprobe.** Die Bedingung `redeemed_by IS NULL` entfernen, und der Gleichzeitigkeitstest muss rot werden. Die Prüfung auf ein fremdes Gerät vor dem Batch entfernen, und der Test aus Schwerpunkt 2 muss rot werden. Danach zurücksetzen.
- [ ] **Schritt 6: Commit** `worker: licence keys, redeem, device binding and quota`

### Task 3: Launcher-Endpunkte im Worker

**Dateien:**
- Erstellen: `worker/src/routes/licence.ts`, `worker/test/routes.test.mjs`
- Ändern: `worker/src/routes/session.ts`, `worker/src/index.ts`

**Schnittstellen:**
- Verwendet: `redeemKey`, `licenceState`, `normalizeKey` (Aufgabe 2); `getSession`, `checkRateLimit` vorhanden.
- Liefert:
  - `POST /licence/redeem`. Kopf: `Authorization: Bearer <session>`, `X-HWID`. Body `{ key }`. Antwort `{ ok: true, tier, expiresAt }` oder `{ ok: false, error: { code, message } }`.
  - `GET /session/validate` liefert zusätzlich `licenceStatus: LicenceStatus` und `licence: { tier, expiresAt } | null` (nur bei `active`). Das Feld `tier` bekommt den echten Wert oder `'none'`.

- [ ] **Schritt 1: Fehlschlagende Tests** (`worker/test/routes.test.mjs`, Sitzung direkt in D1 anlegen, Discord per `stubDiscord`: Mitglied ja):
  - `redeem without session → 401 E_TOKEN_EXPIRED`; `without X-HWID → E_HWID_MISMATCH`.
  - `redeem ok → 200 { ok, tier, expiresAt }`.
  - `redeem rate limit`: 5 ungültige Schlüssel → je `E_LICENCE_INVALID`; der 6. (auch ein gültiger) → `E_RATE_LIMIT`. Nach 601 s (KV-Ablauf im Harness vorspulen) geht es wieder. Erfolgreiche Versuche zählen nicht.
  - `audit never contains the key`: nach Einlösen und Fehlversuch enthält keine `audit_log.meta` den Klartext.
  - `validate reports licence`: ohne Lizenz `licenceStatus: 'none'`, `licence: null`; nach Einlösen `active` mit `expiresAt`; Nicht-Mitglied weiterhin `E_GUILD_MISSING`.
- [ ] **Schritt 2: Ausführen** → FAIL.
- [ ] **Schritt 3: Umsetzen.**
  - Zählung der Fehlversuche in KV unter `rl:redeem:<discordId>`, TTL 600.
  - In `routes/session.ts` nach der Mitgliedsprüfung `licenceState` aufrufen.
- [ ] **Schritt 4: Ausführen** → PASS; `tsc` ok.
- [ ] **Schritt 5: Commit** `worker: /licence/redeem and licence status in /session/validate`

### Task 4: Interaktionen und Admin-Befehle

**Dateien:**
- Erstellen:
  - `worker/commands.json`;
  - `worker/src/lib/interactions.ts`;
  - `worker/src/routes/interactions.ts`;
  - `worker/scripts/register-commands.mjs`;
  - `worker/test/interactions.test.mjs`.
- Ändern:
  - `worker/src/index.ts`;
  - `worker/src/types.ts` (`Env`: `DISCORD_PUBLIC_KEY`, `TEAM_ROLE_ID`, `TICKET_CHANNEL_ID`);
  - `worker/tsconfig.json` (`resolveJsonModule: true`).

**Schnittstellen:**
- Verwendet: alle Funktionen aus Aufgabe 2.
- Liefert:
  - `verifyInteraction(publicKeyHex: string, signatureHex: string, timestamp: string, body: string): Promise<boolean>`. Ed25519 über `crypto.subtle.importKey('raw', …, { name: 'Ed25519' })`; Nachricht ist `timestamp + body`; jeder Fehler ergibt `false`.
  - `handleInteraction(request, env, ctx): Promise<Response>`. Ungültige Signatur → 401. Typ 1 → `{ type: 1 }`. Typ 2 (Befehl) → Aufruf des passenden Befehls. Typ 3 (Knopf) → weitergereicht an `handleComponent(interaction, env, ctx)` aus Aufgabe 5; bis dahin antwortet es ephemer „Unbekannte Aktion“.
  - `ephemeral(content: string)` → `Response` mit `{ type: 4, data: { content, flags: 64, allowed_mentions: { parse: [] } } }`.
  - `worker/commands.json`: Array mit zwei Befehlen `key` und `lizenz`, jeweils `default_member_permissions: "0"` und `contexts: [0]`.
    - Unterbefehle (Typ 1) von `key`:
      - `erstellen`: `stufe` (STRING, Pflicht, choices `1d`… mit den Labels), `anzahl` (INTEGER 1–10), `notiz` (STRING, max. 200);
      - `info`: `schluessel` (STRING, Pflicht);
      - `sperren`: `schluessel` (STRING, Pflicht), `grund` (STRING).
    - Unterbefehle von `lizenz`:
      - `info`: `nutzer` (USER, Pflicht);
      - `geraet-zuruecksetzen`: `nutzer` (USER, Pflicht), `erzwingen` (BOOLEAN);
      - `entsperren`: `nutzer` (USER, Pflicht).
  - `worker/scripts/register-commands.mjs [--env prod]`:
    - liest Bot-Token mit `readDevVar` aus `worker/.dev.vars`, Anwendungs-ID und `GUILD_ID` aus `wrangler.toml` (je Umgebung);
    - ruft `PUT /applications/{app}/guilds/{guild}/commands` mit `commands.json` auf;
    - gibt nur Namen und Anzahl aus;
    - druckt zusätzlich die `verify_key` aus `GET /applications/@me`, für `DISCORD_PUBLIC_KEY`;
    - Modus `--ids-only`: registriert nichts und listet nur `verify_key`, die ID des Kanals, den
      `resolveChannel` (aus `discord/setup/lib.mjs`) für `#tickets` wählt, und die ID der Rolle
      namens „Team“ (`/^team$/i`). Wird in Aufgabe 6 benutzt.

- [ ] **Schritt 1: Fehlschlagende Tests** (`worker/test/interactions.test.mjs`, signiert mit `testKeyPair()`):
  - `rejects bad signature → 401`; `rejects body changed after signing → 401`; `PING → { type: 1 }`.
  - `non-admin gets refusal`: `member.roles = ['team-role']`, `/key erstellen` → Status 200, `flags: 64`, Inhalt enthält „Keine Berechtigung“, keine Zeile in `licence_keys`.
  - **(Review-Schwerpunkt 5)** `command without member` (Feld `user` statt `member`) → Status 200, ephemer, Ablehnung, kein Fehler.
  - `/key erstellen stufe:1m anzahl:3` als Admin → ephemer. Der Inhalt enthält 3 Schlüssel im Muster in einem Codeblock, die Stufe „1 Monat“ und den Hinweis, dass die Laufzeit beim Einlösen startet. In D1 stehen 3 Zeilen mit `created_by` = Admin-ID.
  - `anzahl:11` → Ablehnung ohne Zeilen.
  - `/key info` zeigt Stufe, „noch nicht eingelöst“ bzw. Einlöser (`<@id>`) und Ablauf als Discord-Zeitstempel `<t:…:f>`; Lifetime als „unbegrenzt“.
  - `/key sperren` auf einen eingelösten Schlüssel nennt, dass die Lizenz von `<@id>` gesperrt ist; `/lizenz entsperren` hebt das auf.
  - `/lizenz geraet-zuruecksetzen`: Der dritte Wechsel in 30 Tagen antwortet mit dem Text zu `E_HWID_QUOTA` („Gerätewechsel-Kontingent aufgebraucht.“) und dem Hinweis auf `erzwingen:ja`.
  - `/lizenz info` für ein Konto ohne Lizenz → „keine Lizenz“.
- [ ] **Schritt 2: Ausführen** → FAIL.
- [ ] **Schritt 3: Umsetzen.** `index.ts`: `POST /interactions` → `handleInteraction`; CORS-Kopfzeilen dort nicht nötig, sie stören aber auch nicht. Den Body einmal als Text lesen, damit die Signaturprüfung exakt die empfangenen Bytes prüft.
- [ ] **Schritt 4: Ausführen** → PASS; `tsc` ok.
- [ ] **Schritt 5: Gegenprobe.** Die Admin-Prüfung entfernen → der Test für Nicht-Admins wird rot. Die Signaturprüfung immer `true` liefern lassen → die 401-Tests werden rot. Danach zurücksetzen.
- [ ] **Schritt 6: Commit** `worker: Discord interactions endpoint and admin key commands`

### Task 5: Tickets

**Dateien:**
- Erstellen:
  - `worker/src/lib/discord-bot.ts`;
  - `worker/src/lib/tickets.ts`;
  - `worker/src/routes/tickets.ts`;
  - `worker/test/tickets.test.mjs`.
- Ändern:
  - `worker/src/routes/interactions.ts` (Knöpfe);
  - `worker/src/index.ts`.

**Schnittstellen:**
- Liefert:
  - `bot(env, method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }>`. Ruft `https://discord.com/api/v10` mit `Authorization: Bot <token>` auf; wirft nur bei Netzfehlern.
  - `openTicket(env, { discordId: string; username: string; kind: 'lizenz' | 'support'; source: 'launcher' | 'discord'; now: number }): Promise<{ ok: true; url: string; created: boolean } | { ok: false; code: 'E_RATE_LIMIT' | 'E_INTERNAL' }>`
  - `closeTicket(env, { threadId: string; actorId: string; actorRoles: string[]; now: number }): Promise<'closed' | 'forbidden' | 'unknown'>`
  - `handleComponent(interaction, env, ctx): Promise<Response>`. Kennt die `custom_id`s:
    - `ticket:open`: ephemere Auswahl mit den Knöpfen „Lizenz kaufen“ (`ticket:new:lizenz`) und „Support“ (`ticket:new:support`);
    - `ticket:new:lizenz` und `ticket:new:support`: Typ 5 (zurückgestellt, ephemer); `ctx.waitUntil` öffnet das Ticket und schreibt den Link per `PATCH /webhooks/{app}/{token}/messages/@original`;
    - `ticket:close`.
  - `POST /tickets` (Launcher, Bearer). Antwort `{ ok: true, url }`; Art immer `lizenz`; Nutzername aus `users.username`.
- Ablauf in `openTicket`:
  1. `INSERT` des Datensatzes mit `thread_id = NULL`. Schlägt der eindeutige Index fehl, gibt es schon ein offenes Ticket.
  2. Dessen Thread per `GET /channels/{id}` prüfen. Bei 404 wird der Datensatz geschlossen und von vorn begonnen (höchstens einmal).
  3. Sonst dessen URL mit `created: false` zurückgeben.
  4. Neu: Thread anlegen mit `POST /channels/{TICKET_CHANNEL_ID}/threads`: `{ name: '<kind>-<username>' (max. 100 Zeichen, nur [a-z0-9-]), type: 12, invitable: false, auto_archive_duration: 10080 }`.
  5. Nutzer hinzufügen: `PUT …/thread-members/{discordId}`.
  6. Erste Nachricht mit `allowed_mentions: { roles: [TEAM_ROLE_ID, ADMIN_ROLE_ID], users: [discordId] }` und einem Knopf `ticket:close` („Ticket schließen“).
  7. `thread_id` setzen.

  Schlägt ein Discord-Aufruf fehl, wird der Datensatz gelöscht und `E_INTERNAL` zurückgegeben.
- Tages-Grenze: Gezählt werden `tickets` mit `created_at > now − 86400` je Konto, Höchstwert 3. Die Wiederverwendung eines offenen Tickets zählt nicht.
- URL: `https://discord.com/channels/{GUILD_ID}/{thread_id}`.

- [ ] **Schritt 1: Fehlschlagende Tests** (`worker/test/tickets.test.mjs`, Discord gestubbt):
  - `opens private thread and adds user`: Aufrufe in der Reihenfolge POST threads (Body `type: 12`, `invitable: false`), PUT thread-member, POST message. Die Nachricht erwähnt `<@&team-role>` und `<@&admin-role>`, `allowed_mentions.roles` enthält beide. Die Antwort-URL passt.
  - `kinds are separate`: Ein offenes Lizenz-Ticket blockiert kein Support-Ticket.
  - **(Review-Schwerpunkt 3)** `concurrent open → one thread`: zwei gleichzeitige `openTicket` für dasselbe Konto und dieselbe Art → genau ein `POST …/threads`; beide bekommen dieselbe URL.
  - **(Review-Schwerpunkt 4)** `deleted thread is replaced`: Datensatz offen, `GET /channels/{id}` → 404 → alter Datensatz `closed_at` gesetzt, neuer Thread angelegt.
  - `daily limit`: 3 angelegte und geschlossene Tickets → beim vierten `E_RATE_LIMIT`, kein Discord-Aufruf.
  - `discord failure leaves no open row`: POST threads → 403 → `E_INTERNAL`, danach kein offener Datensatz.
  - `close`: Inhaber, Team und Admin dürfen schließen (`PATCH /channels/{id}` mit `archived: true, locked: true`), ein Fremder → `'forbidden'`.
  - `POST /tickets` ohne Sitzung → `E_TOKEN_EXPIRED`; mit Sitzung → `{ ok, url }`.
  - `ticket:new:lizenz` per Interaktion → Antwort Typ 5 mit `flags: 64`; nach `ctx.flush()` ein `PATCH …/messages/@original` mit der URL.
- [ ] **Schritt 2: Ausführen** → FAIL.
- [ ] **Schritt 3: Umsetzen.**
- [ ] **Schritt 4: Ausführen** → PASS; `tsc` ok.
- [ ] **Schritt 5: Gegenprobe.** Den eindeutigen Index aus `schema.sql` entfernen → der Gleichzeitigkeitstest wird rot. Danach zurücksetzen.
- [ ] **Schritt 6: Commit** `worker: ticket threads from Discord button and launcher`

### Task 6: Konfiguration

**Dateien:**
- Ändern:
  - `worker/wrangler.toml` (Staging und `[env.prod.vars]`);
  - `worker/README.md`;
  - `worker/.dev.vars.example` (Kommentar zu `register-commands.mjs`).

**Schnittstellen:** liefert die Vars `TICKET_CHANNEL_ID`, `TEAM_ROLE_ID` und `DISCORD_PUBLIC_KEY`, die Aufgaben 4 und 5 aus `env` lesen.

- [ ] **Schritt 1: IDs ermitteln.**
  - Liegt `worker/.dev.vars` mit Bot-Token vor: `node worker/scripts/register-commands.mjs --ids-only`. Das ist ein Zusatzmodus des Skripts aus Aufgabe 4. Er listet:
    - `verify_key`;
    - die ID des Kanals, den `resolveChannel` für `#tickets` wählt;
    - die ID der Rolle namens „Team“.
  - Sonst den Betreiber nach diesen drei Werten fragen. Alle drei sind öffentlich.
- [ ] **Schritt 2: In `wrangler.toml` eintragen**, gleiche Werte für Staging und Produktion (ein Server, eine App).
- [ ] **Schritt 3: Prüfen**: `cd worker && npx wrangler deploy --dry-run` und `npx wrangler deploy --dry-run --env prod`. Erwartet: Unter „Vars“ stehen beide Male die drei neuen Werte.
- [ ] **Schritt 4: README** ergänzen:
  - neuer Abschnitt „Bot-Befehle und Tickets“;
  - Interactions Endpoint URL im Developer Portal;
  - `register-commands.mjs`;
  - in den Servereinstellungen unter Integrationen der Admin-Rolle die Befehle `key` und `lizenz` erlauben (wegen `default_member_permissions: "0"`).
- [ ] **Schritt 5: Commit** `worker: ticket channel, team role and interaction key config`

### Task 7: Launcher

**Dateien:**
- Ändern:
  - `src/types/index.ts`;
  - `src/main/service.ts`, `src/main/flow.ts`, `src/main/ipc.ts`, `src/main/preload.ts`;
  - `src/mock/scenario.ts`;
  - `src/renderer/index.html`, `src/renderer/app.ts`;
  - `loader/api/contract.json`;
  - `test/auth.test.mjs`.

**Schnittstellen:**
- Verwendet: Worker-Antworten aus Aufgaben 3 und 5.
- Liefert (`src/types/index.ts`):
  - `export type LicenceStatus = 'none'|'active'|'expired'|'revoked'|'hwid_mismatch'`
  - `LauncherService.checkGuild()`: `Result<{ isMember: boolean; inviteUrl: string; licence: { status: LicenceStatus; expiresAt: number | null } }>`
  - `LauncherService.redeem(key, hwid)`: `Result<{ expiresInDays: number | null }>` (`null` = Lifetime)
  - `LauncherService.requestLicence()`: `Result<{ url: string }>`
  - `AppState.ready.expiresInDays: number | null`
  - IPC `'app:request-licence': { args: []; result: void }`; `Bridge.requestLicence(): Promise<void>`
  - Restlaufzeit in Tagen: `Math.max(0, Math.ceil((expiresAt − now) / 86400))`.

- [ ] **Schritt 1: Fehlschlagende Tests** in `test/auth.test.mjs`. Den Fake-Worker um `/licence/redeem` und `/tickets` erweitern; `/session/validate` liefert `licenceStatus`/`licence`:
  - `checkGuild passes licence status through`: `active` mit `expiresAt`; `none` → `{ status: 'none', expiresAt: null }`.
  - `redeem sends key, token and HWID`: Body `{ key: 'ABCD-EFGH-JKMN' }`, Kopf `Bearer T1` und `X-HWID`. `expiresAt = now + 3·86400` ergibt `expiresInDays: 3`, Lifetime ergibt `null`.
  - `redeem errors keep contract codes`: `E_LICENCE_INVALID` → deutscher Text aus `errors.ts`.
  - `requestLicence returns thread url`; ohne Sitzung `E_TOKEN_EXPIRED`.
- [ ] **Schritt 2: Ausführen** `node --test test/` → FAIL.
- [ ] **Schritt 3: Umsetzen.**
  - `service.ts`: `redeem`, `checkGuild` (Lizenz aus validate), `requestLicence` über die API.
  - `scenario.ts` (Testdaten):
    - `checkGuild` liefert `licence: { status: 'none', expiresAt: null }`, damit der Smoke-Test den Schlüssel-Bildschirm weiter sieht;
    - `redeem` bleibt bei 27 Tagen;
    - `requestLicence` → `ok({ url: 'https://discord.com/channels/1560633581502599311' })`.
  - `flow.ts`: Bei `isMember` und `licence.status === 'active'` → `ready.expiresInDays` setzen und direkt `runPreflight()`. Sonst `toLicense(text)`:
    - `none`: „Gib deinen Lizenzschlüssel ein.“;
    - `expired`: „Deine Lizenz ist abgelaufen. Löse einen neuen Schlüssel ein.“;
    - `revoked` → `showError(E_LICENCE_REVOKED, null, toLogin)`;
    - `hwid_mismatch` → `showError(E_HWID_MISMATCH, null, toLogin)`.
  - `Flow.requestLicence(): Promise<string | null>`. Setzt `license.text` auf „Ticket in Discord geöffnet.“ bzw. `"<code> · <message>"` in `license.error`.
  - `ipc.ts`: `handle('app:request-licence', noArgs, async () => { const url = await flow.requestLicence(); if (url && isAllowedExternalUrl(url)) void shell.openExternal(url); })`.
  - `index.html`: im `.bottom` des Lizenz-Bildschirms ein zweiter Knopf `#btn-request-licence` „Noch keinen Schlüssel? Lizenz anfragen“, Klasse wie die anderen Neben-Knöpfe in der Datei.
  - `app.ts`:
    - Klick → `bridge.requestLicence()`; deaktiviert bei `busy`;
    - `expiryText(null)` → „Lizenz: unbegrenzt.“;
    - `renderExpiryBanner(null)` blendet aus.
  - `contract.json`: `ipc_channels['app:request-licence']`; `service_methods.redeem.result_ok.expiresInDays` „number | null (null = Lifetime)“; `service_methods.requestLicence`; `checkGuild.result_ok.licence`.
- [ ] **Schritt 4: Ausführen.**
  - `node --test test/` → PASS.
  - `npm run typecheck && npm run build && npm run check:static` → alles grün.
  - `node scripts/smoke.mjs` läuft bis zur bekannten Stelle (veraltete Codes `E101`; nicht Teil dieses Plans), alle Schritte davor OK.
- [ ] **Schritt 5: Commit** `launcher: real licence redeem, skip key screen with active licence, request licence ticket`

### Task 8: Ticket-Knopf über das Setup-Skript

**Dateien:**
- Ändern:
  - `discord/setup/content.mjs` (`POSTS.tickets`);
  - `discord/setup/setup.mjs` (Ziel `tickets`, Knopf-Komponenten, Rechteprüfung);
  - `discord/setup/setup.flow.test.mjs`;
  - `discord/assets/README.md`.

**Schnittstellen:**
- Liefert:
  - `POSTS.tickets = { title: 'Tickets', head: 'nx_ticket', needs: ['nx_ticket', 'nx_arrow'], button: { custom_id: 'ticket:open', label: 'Ticket öffnen' } }`.
  - `buildPost('tickets', …)` liefert einen Text: wofür Tickets da sind (Lizenz kaufen, Support), dass das Ticket privat ist, dass pro Art eines offen sein kann, und dass der Launcher ein Lizenz-Ticket selbst öffnen kann.
  - Nachrichten-Body der **letzten** Nachricht eines Posts mit `button`: `components: [{ type: 1, components: [{ type: 2, style: 1, custom_id, label }] }]` beim POST und beim PATCH.

- [ ] **Schritt 1: Fehlschlagende Tests** in `setup.flow.test.mjs` (Fake-Server wie vorhanden):
  - `tickets post carries the open button`: Die letzte Nachricht in `#tickets` hat genau eine Komponente mit `custom_id: 'ticket:open'`; ein zweiter Lauf bearbeitet sie (PATCH mit Komponenten) statt eine neue zu posten.
  - `plan warns about missing thread permissions`: Fehlt dem Bot im Fake „Private Threads erstellen“ (Bit 36), „In Threads senden“ (Bit 38) oder „Threads verwalten“ (Bit 34), meldet der Plan die fehlenden Rechte namentlich. Der Post wird trotzdem gesetzt.
- [ ] **Schritt 2: Ausführen** `node --test discord/` → FAIL.
- [ ] **Schritt 3: Umsetzen.**
  - `tickets` von `refs` zu `targets` verschieben.
  - `PERM` um `MANAGE_THREADS: 1n << 34n`, `CREATE_PRIVATE_THREADS: 1n << 36n`, `SEND_MESSAGES_IN_THREADS: 1n << 38n` erweitern.
  - Die Rechte werden aus den Rollenrechten bestimmt, wie für die anderen Prüfungen. Kanal-Überschreibungen von #tickets kommen dazu, falls die vorhandene Prüfung sie schon auswertet. Sonst ein Hinweis, dass nur die Rollenrechte geprüft sind.
- [ ] **Schritt 4: Ausführen** `node --test discord/` → PASS.
- [ ] **Schritt 5: README** im Abschnitt Posts um den Ticket-Knopf und die drei Thread-Rechte ergänzen.
- [ ] **Schritt 6: Commit** `discord/setup: ticket panel with open button, thread permission check`

### Task 9: Rollout auf Staging

Schritt 1 **vor** dem Merge nach `master`; die Schritte 2–5 erst, wenn Aufgaben 1–8 auf `master` sind.

- [ ] **Schritt 1: Schema anwenden, vor dem Merge, auf beiden Datenbanken.** Der Push auf `master` deployt beide Worker (`n-launcher-api-staging` und `n-launcher-api-prod`), und `/session/validate` liest ab dann `licences`; fehlt die Tabelle, endet jeder Login mit 500. Darum in `worker/` `npm run db:migrate:staging` und `npm run db:migrate:prod` ausführen (beide wenden `schema.sql` remote an). Das Schema ist additiv (`IF NOT EXISTS`, nur neue Tabellen und Indizes) und für den bisherigen Code harmlos. Prüfen: `SELECT name FROM sqlite_master WHERE type = 'table'` listet in beiden Datenbanken die vier neuen Tabellen. Verkauf bleibt trotzdem auf Staging, bis Produktion eingerichtet ist (Vars leer → keine Befehle, keine Tickets).
- [ ] **Schritt 2: Deploy prüfen.**
  - Der Push auf `master` baut den Worker.
  - Danach `GET /health` → 200.
  - `POST /interactions` ohne Signatur → 401.
  - `POST /licence/redeem` ohne Sitzung → `E_TOKEN_EXPIRED`.
- [ ] **Schritt 3: Befehle registrieren**: `node worker/scripts/register-commands.mjs` → „2 Befehle registriert (key, lizenz)“.
- [ ] **Schritt 4: Betreiber-Schritte** (der Betreiber führt sie aus, wir leiten an):
  - Developer Portal → General Information → Interactions Endpoint URL = `https://n-launcher-api-staging.cherno-site.workers.dev/interactions` → Speichern. Discord prüft mit PING; die Signaturprüfung muss dafür schon live sein.
  - Servereinstellungen → Integrationen → App → Befehle `key`, `lizenz` für die Admin-Rolle erlauben.
  - `node discord/setup/setup.mjs --only posts --post --show-content` prüfen, dann mit `--apply` den Ticket-Knopf setzen.
- [ ] **Schritt 5: Abnahme von Hand** (Betreiber, mit uns):
  1. `/key erstellen stufe:1 Tag`;
  2. im Launcher einlösen;
  3. Neustart → Schlüssel-Bildschirm wird übersprungen;
  4. „Lizenz anfragen“ → Thread öffnet sich;
  5. „Ticket öffnen“ in #tickets → Auswahl → Thread;
  6. „Ticket schließen“;
  7. `/key sperren` → Launcher meldet `E_LICENCE_REVOKED`;
  8. `/lizenz entsperren`.

  Ergebnis in `worker/README.md` unter „Abgenommen auf Staging am …“ festhalten. Commit `worker: staging rollout notes`.
