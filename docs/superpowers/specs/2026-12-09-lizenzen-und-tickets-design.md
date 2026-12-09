# Lizenzschlüssel und Tickets über den Discord-Bot

Stand: 2026-12-09 · Status: freigegeben am 2026-12-09

## Worum es geht

Lizenzen für den N Launcher sollen über den eigenen Discord-Server verkauft werden. Es gibt fünf
Laufzeiten: **1 Tag, 3 Tage, 1 Woche, 1 Monat, Lifetime**.

Ablauf, wie ihn der Betreiber beschrieben hat:

1. Ein Käufer öffnet ein **Ticket**, entweder selbst in Discord oder aus dem Launcher. Der Launcher
   schickt jemanden ohne Schlüssel zu Discord, und dort ist für ihn automatisch ein Ticket angelegt.
2. Der Betreiber oder ein Kollege klärt im Ticket den Kauf. Die Bezahlung läuft außerhalb des
   Systems und ist nicht Teil dieses Projekts.
3. Er erzeugt per Bot-Befehl einen **Schlüssel** der gewünschten Stufe und gibt ihn ins Ticket.
4. Der Käufer tippt den Schlüssel im Launcher ein. Die Lizenz wird an sein Discord-Konto und sein
   Gerät gebunden.

Warum Schlüssel (Weg B) und nicht direkte Vergabe ans Konto: Das hat der Betreiber so entschieden.
Schlüssel lassen sich auch außerhalb von Discord weitergeben.

## Ziele

- Admins erzeugen, prüfen und sperren Schlüssel mit Slash-Befehlen in Discord.
- Käufer öffnen ein Ticket per Knopf in #tickets oder per Knopf im Launcher.
- Der Launcher löst echte Schlüssel beim Worker ein, statt Testdaten zu benutzen.
- Wer bereits eine laufende Lizenz hat, kommt ohne Schlüssel-Bildschirm durch.
- Der Launcher zeigt die Restlaufzeit an, bei Lifetime „unbegrenzt“.

## Nicht-Ziele

- Bezahlung, Shop-Anbindung, Preise. Preise stehen weiter nur in #download.
- Ein Bot-Programm, das dauerhaft läuft (Gateway): kein Online-Status, kein Reagieren auf Ereignisse.
- Automatisches Schließen von Tickets, Transkripte, Ticket-Statistiken.
- Systemprüfung, Download und Start im Launcher bleiben Testdaten (eigenes späteres Projekt).

## Was es nicht werden darf (Anti-Ziele)

- Schlüssel, die im Klartext in der Datenbank stehen. Ein Datenbank-Abzug darf keine noch nicht
  eingelösten Schlüssel verraten.
- Befehle, die jemand ohne Admin-Rolle ausführen kann. Das gilt auch, wenn Discord die Rechte an den
  Befehlen falsch eingestellt hat.
- Schlüssel, die sich durch Ausprobieren erraten lassen.
- Ein Schlüssel, der zweimal eingelöst werden kann, auch nicht bei zwei gleichzeitigen Anfragen.

## Vorgaben

- Alles läuft im vorhandenen Worker `worker/` (Cloudflare Workers, D1, KV). Er wird automatisch aus
  GitHub `master` deployt.
- Schlüsselformat bleibt `^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$`. Es steht in `loader/api/contract.json`,
  im Launcher (Eingabemaske, `LICENSE_PATTERN`) und im IPC-Validator.
- Fehlercodes kommen aus `loader/api/contract.json`. Neue Codes kommen dort hinein und in
  `src/main/errors.ts`; der Drift-Test vergleicht beide Wort für Wort. Vorhanden sind schon
  `E_LICENCE_INVALID`, `E_LICENCE_EXPIRED`, `E_LICENCE_REVOKED`, `E_HWID_MISMATCH`, `E_HWID_QUOTA`,
  `E_BANNED`, `E_RATE_LIMIT`, `E_FORBIDDEN`.
- Discord-Regeln aus früheren Runden:
  - Die Rollenprüfung für Nutzer im Launcher läuft über den Nutzer-Token, nicht den Bot-Token.
  - Der Bot-Token ist nur für Bot-Aktionen da (Threads, Nachrichten, Befehle registrieren).
  - Secrets stehen nur in Cloudflare (bzw. lokal in der git-ignorierten `worker/.dev.vars`).
- Eine Discord-App kann Interaktionen nur an **eine** URL schicken. Bis Produktion live ist, ist das
  der Staging-Worker. Beim Umstieg ändert der Betreiber die URL im Developer Portal.
- **Verkauft wird erst, wenn Produktion steht** (Entscheidung des Betreibers). Staging ist nur zum
  Testen, alle Schlüssel, Lizenzen und Tickets dort dürfen verloren gehen. Eine Übernahme von
  Staging nach Produktion gibt es nicht.
- Rollen (Entscheidung des Betreibers):
  - **Team** sieht und bearbeitet Tickets: wird erwähnt und darf schließen.
  - **Admin** darf zusätzlich alle `/key`- und `/lizenz`-Befehle.
  - Team hat keine Befehlsrechte.
- Launcher-Sicherheit bleibt unverändert:
  - Der Renderer hat kein Netz; API-Aufrufe laufen über `net.fetch` im Main-Prozess.
  - `shell.openExternal` öffnet nur `https://discord.com` und `https://discord.gg`.

## Bauweisen, die erwogen wurden

1. **Alles im Worker per HTTP-Interaktionen** (gewählt). Discord schickt Slash-Befehle und Knopfdrücke
   an den Worker; der Worker ruft für Threads und Nachrichten die Discord-REST-API mit dem Bot-Token
   auf. Es gibt keinen zusätzlichen Server und keine Kosten, und Schlüssel und Einlösen liegen in
   derselben Datenbank. Preis: Der Bot sieht keine Ereignisse und erscheint offline.
2. **Eigenes Bot-Programm, das dauerhaft läuft** (discord.js o. ä.), das den Worker fragt.
   Verworfen: Es braucht einen Rechner rund um die Uhr, und der Bot-Token läge an einer zweiten Stelle.
3. **Ticket als eigener Kanal** statt privatem Thread. Verworfen: umständlichere Rechteverwaltung und
   ein Limit von 500 Kanälen. Private Threads lassen sich einfach archivieren.

Ein fremder Ticket-Bot (Ticket Tool) ist nicht im Einsatz. Er hätte sich auch nicht aus dem Launcher
heraus auslösen lassen.

Entschieden: **Weg 1 mit privaten Threads in #tickets.**

## Entwurf

### Datenbank (neu in `worker/schema.sql`, alles `IF NOT EXISTS`)

`licence_keys`: ein Datensatz je erzeugtem Schlüssel.

| Spalte | Bedeutung |
|---|---|
| `key_hash` | SHA-256 des normalisierten Schlüssels (Großbuchstaben, mit Bindestrichen), Primärschlüssel |
| `key_hint` | die letzten 4 Zeichen, zur Anzeige in `/key info` und Protokollen |
| `tier` | `1d` \| `3d` \| `1w` \| `1m` \| `lifetime` |
| `created_by`, `created_at` | Discord-ID des Admins, Zeit |
| `redeemed_by`, `redeemed_at` | Discord-ID des Käufers, Zeit; NULL bis eingelöst |
| `revoked_at`, `revoked_by` | NULL bis gesperrt |
| `note` | optional, Freitext des Admins (z. B. Ticket-Link) |

`licences`: höchstens eine Lizenz je Discord-Konto.

| Spalte | Bedeutung |
|---|---|
| `discord_id` | Primärschlüssel |
| `tier` | höchste aktuell gültige Stufe |
| `expires_at` | Unix-Sekunden; NULL = Lifetime |
| `hwid` | gebundenes Gerät (SHA-256 hex), gesetzt beim ersten Einlösen |
| `hwid_changes` | Anzahl der Gerätewechsel durch Admins |
| `revoked_at` | NULL oder Zeitpunkt der Sperre |

`tickets`: höchstens ein offenes Ticket je Nutzer **und Art**.

| Spalte | Bedeutung |
|---|---|
| `thread_id` | Primärschlüssel |
| `discord_id` | Käufer bzw. Fragender |
| `kind` | `lizenz` \| `support` |
| `source` | `launcher` \| `discord` |
| `created_at`, `closed_at` | Zeiten |

Index auf `tickets(discord_id, kind, closed_at)`.

`hwid_resets`: ein Datensatz je Gerätewechsel (`discord_id`, `reset_by`, `forced` 0/1, `created_at`),
für die 30-Tage-Grenze.

### Laufzeit-Regeln

- Die Laufzeit startet **beim Einlösen**, nicht beim Erzeugen. Ein Schlüssel ohne Einlösung verfällt nicht.
- **Verlängern:** Wer eine laufende Lizenz hat und einen weiteren Schlüssel einlöst, bekommt
  `expires_at = max(jetzt, expires_at) + Dauer`. Lifetime setzt `expires_at = NULL`, und danach
  ändert nichts mehr die Laufzeit.
- Dauern: 1 Tag = 86 400 s, 3 Tage, 1 Woche = 7 Tage, 1 Monat = **30 Tage** (feste Länge, keine
  Kalendermonate).
- **Gerätebindung:** Das erste Einlösen bindet `hwid`. Einlösen oder Prüfen von einem anderen Gerät
  ergibt `E_HWID_MISMATCH`. Das Gerät wechselt nur ein Admin per Befehl (Regel aus #regeln:
  „Gerätewechsel nur über den Support“).
- **Grenze für Gerätewechsel** (Entscheidung des Betreibers): höchstens **2 Wechsel in 30 Tagen** je
  Konto. Danach antwortet `/lizenz geraet-zuruecksetzen` mit dem Text zu `E_HWID_QUOTA` und setzt
  nicht zurück. Mit `erzwingen:ja` setzt ein Admin trotzdem zurück; das wird als `forced` gezählt.
  Im Launcher zeigt `E_HWID_MISMATCH` weiter den Weg über den Support.
- Eine gesperrte Lizenz (`revoked_at`) ergibt `E_LICENCE_REVOKED`. Das Sperren eines einzelnen
  Schlüssels betrifft nur diesen Schlüssel: noch nicht eingelöst, wird er ungültig; schon eingelöst,
  wird die Lizenz des Einlösers gesperrt.
- **Sperre ist aufhebbar:** `/lizenz entsperren` setzt `revoked_at` zurück; die Restlaufzeit gilt
  wieder. Solange gesperrt, schlägt jedes Einlösen mit `E_LICENCE_REVOKED` fehl.

### Schlüssel erzeugen

- Zufall aus `crypto.getRandomValues`, Alphabet ohne verwechselbare Zeichen (`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`,
  32 Zeichen). Das passt weiter zum Muster `[A-Z0-9]`. 12 Zeichen ergeben 60 Bit Zufall.
- Gespeichert wird nur `key_hash` und `key_hint`. Den Klartext sieht ausschließlich der Admin in der
  Bot-Antwort.

### Worker-Endpunkte

**`POST /interactions`** (Discord ruft ihn auf):
- Prüft die Ed25519-Signatur (`X-Signature-Ed25519`, `X-Signature-Timestamp`) gegen
  `DISCORD_PUBLIC_KEY` per `crypto.subtle`. Ungültig → 401.
- `PING` → `PONG`.
- Slash-Befehle (siehe unten) und Knöpfe (`ticket:open`, `ticket:close`).
- Admin-Prüfung bei jedem Befehl serverseitig: `member.roles` aus der Interaktion enthält `ADMIN_ROLE_ID`.
  Sonst ephemere Antwort „Keine Berechtigung“. Zusätzlich setzt die Registrierung
  `default_member_permissions` so, dass normale Mitglieder die Befehle gar nicht sehen.

**`POST /licence/redeem`** (Launcher): Bearer-Sitzung, `X-HWID`, Body `{ key }`.
- Formatprüfung; normalisieren; Hash nachschlagen.
- Unbekannt oder bereits eingelöst → `E_LICENCE_INVALID`. Gesperrt → `E_LICENCE_REVOKED`.
  Ausnahme: Hat dasselbe Konto den Schlüssel schon eingelöst und ist die Lizenz nicht gesperrt und an
  dieses Gerät gebunden, antwortet der Worker wie beim ersten Einlösen mit der aktuellen Lizenz und
  schreibt nichts. So ist ein Wiederholen nach Zeitüberschreitung kein Fehlversuch.
- Lizenz des Kontos gesperrt → `E_LICENCE_REVOKED`. Fremdes Gerät gebunden → `E_HWID_MISMATCH`.
- Einlösen und Lizenz schreiben in **einer** D1-Batch-Transaktion mit
  `UPDATE licence_keys SET redeemed_by=… WHERE key_hash=? AND redeemed_by IS NULL AND revoked_at IS NULL`.
  Nur wenn genau eine Zeile betroffen ist, wird die Lizenz angelegt oder verlängert. So kann kein
  Schlüssel doppelt eingelöst werden.
- Bremse gegen Ausprobieren: höchstens 5 fehlgeschlagene Versuche je Konto in 10 Minuten (KV), danach
  `E_RATE_LIMIT`. Jeder Versuch kommt ins `audit_log`; protokolliert wird `key_hint`, nie der ganze Schlüssel.
- Antwort: `{ ok, tier, expiresAt }` mit `expiresAt` = Unix-Sekunden oder `null` für Lifetime.

**`GET /session/validate`** (vorhanden) liefert zusätzlich die Lizenz:
`licence: { tier, expiresAt } | null`. `null` heißt keine, abgelaufene oder gesperrte Lizenz;
abgelaufen bzw. gesperrt wird über einen Code im Feld `licenceStatus` unterschieden
(`none` | `active` | `expired` | `revoked` | `hwid_mismatch`). Das vorhandene Feld `tier` wird mit
dem echten Wert gefüllt.

**`POST /tickets`** (Launcher): Bearer-Sitzung. Legt immer ein Ticket der Art `lizenz` an.
- Hat der Nutzer ein offenes Lizenz-Ticket, wird dessen Link zurückgegeben, sonst ein neues angelegt.
- Antwort `{ ok, url }` mit `https://discord.com/channels/{GUILD_ID}/{thread_id}`.
- Höchstens 3 neue Tickets je Konto und Tag.

### Ticket anlegen (gemeinsam für Knopf und Launcher)

Der Knopf „Ticket öffnen“ in #tickets fragt zuerst die Art ab: eine ephemere Antwort mit zwei Knöpfen
„Lizenz kaufen“ und „Support“ (Entscheidung des Betreibers). Aus dem Launcher ist die Art immer `lizenz`.

1. Hat der Nutzer schon ein offenes Ticket dieser Art: ephemer den Link darauf zeigen, nichts anlegen.
   Ist dessen Thread gelöscht, für den Bot nicht erreichbar (4xx außer 401 und 429) oder von Hand
   gesperrt, wird das Ticket geschlossen und ein neues angelegt.
2. Private Thread in `TICKET_CHANNEL_ID` anlegen (`type 12`, `invitable: false`), Name
   `lizenz-<username>` bzw. `support-<username>`.
3. Den Nutzer hinzufügen (`PUT /channels/{thread}/thread-members/{user}`).
4. Erste Nachricht:
   - Erwähnung der Team- und der Admin-Rolle (holt beide in den Thread);
   - ein kurzer Text je Art: bei Lizenz „gewünschte Laufzeit nennen“; bei Support „Fehlercode und Log
     anhängen“, wie in #faq;
   - Knopf „Ticket schließen“.
5. Datensatz in `tickets`.

„Ticket schließen“ dürfen der Ticket-Inhaber, Team und Admin. Der Thread wird archiviert und gesperrt,
`closed_at` wird gesetzt. Ist der Thread schon archiviert (nach 7 Tagen ohne Nachricht), wird er dafür
zuerst entarchiviert.

Die Nachricht mit dem Knopf „Ticket öffnen“ in #tickets setzt das vorhandene Setup-Skript
`discord/setup/setup.mjs` als weiteren Post (Marker, Journal und Rücknahme wie bei #faq).

### Slash-Befehle (nur Admin-Rolle, alle Antworten ephemer)

| Befehl | Wirkung |
|---|---|
| `/key erstellen stufe:<…> [anzahl:1–10] [notiz]` | erzeugt Schlüssel und zeigt sie einmalig im Klartext |
| `/key info schluessel:<…>` | Stufe, erzeugt von/wann, eingelöst von/wann, gesperrt?, Restlaufzeit des Einlösers |
| `/key sperren schluessel:<…> [grund]` | Schlüssel bzw. Lizenz sperren (Regel oben) |
| `/lizenz info nutzer:@…` | Lizenz eines Kontos: Stufe, Ablauf, Gerät gebunden ja/nein, Gerätewechsel |
| `/lizenz geraet-zuruecksetzen nutzer:@… [erzwingen:ja]` | löst die Gerätebindung; das nächste Einlösen oder Prüfen bindet neu; Grenze 2 in 30 Tagen, siehe oben |
| `/lizenz entsperren nutzer:@…` | hebt eine Sperre auf |

Die Stufen sind Auswahlfelder mit den Labels „1 Tag“, „3 Tage“, „1 Woche“, „1 Monat“, „Lifetime“.

Registriert werden die Befehle als **Server-Befehle** (sofort sichtbar, nur auf diesem Server) durch
ein Skript `worker/scripts/register-commands.mjs`. Es läuft einmalig bzw. nach Änderungen und liest
den Bot-Token wie `discord/setup` aus `worker/.dev.vars`.

### Launcher

- **Einlösen:** `service.redeem` ruft `POST /licence/redeem`, nicht mehr die Testdaten.
  `expiresInDays` wird aus `expiresAt` berechnet. Für Lifetime braucht `AppState.ready` eine
  Darstellung; Vorschlag: `expiresInDays: null`, und die Anzeige zeigt „Lizenz: unbegrenzt“.
- **Laufende Lizenz überspringt den Schlüssel-Bildschirm:** Die Server-Prüfung nutzt schon
  `/session/validate`. Liefert die Antwort `licenceStatus: active`, geht der Flow direkt zur
  Vorprüfung. Bei `expired` zeigt der Schlüssel-Bildschirm „Deine Lizenz ist abgelaufen …“.
- **Knopf „Noch keinen Schlüssel? Lizenz anfragen“** auf dem Schlüssel-Bildschirm. Ein neuer
  IPC-Kanal `app:request-licence` löst `POST /tickets` aus und öffnet die Thread-URL mit
  `shell.openExternal`; `discord.com` ist schon erlaubt. Der Status-Text sagt „Ticket in Discord
  geöffnet“.
- Testdaten-Modus (`NEXUS_SERVICE=mock`) bleibt für den Smoke-Test vollständig offline.

### Neue Konfiguration

- `wrangler.toml` [vars], für Staging und Produktion:
  - `TICKET_CHANNEL_ID`;
  - `TEAM_ROLE_ID` (die Rolle namens „Team“; das Setup-Skript findet sie schon per Name);
  - `DISCORD_PUBLIC_KEY` (öffentlich, aus dem Developer Portal → General Information).
- **Betreiber im Developer Portal:** „Interactions Endpoint URL“ =
  `https://n-launcher-api-staging.cherno-site.workers.dev/interactions`. Discord prüft die URL beim
  Speichern mit einem PING, der Worker muss also vorher deployt sein.
- Der Bot braucht in #tickets diese Rechte:
  - Private Threads erstellen;
  - In Threads Nachrichten senden;
  - Threads verwalten (archivieren/sperren).
  
  Das Setup-Skript prüft das und meldet fehlende Rechte.

### Neue Fehlercodes

Vermutlich keine nötig. Falls doch, kommen sie in `contract.json` und `errors.ts` zugleich.

## Tests

- Worker: Unit-Tests für
  - Signaturprüfung mit einem Test-Schlüsselpaar;
  - Schlüsselerzeugung (Alphabet, Muster);
  - Laufzeitrechnung (Verlängern, Lifetime);
  - Einlöse-Regeln, auch gleichzeitiges Einlösen desselben Schlüssels;
  - Admin-Prüfung.
- Launcher: die vorhandenen Fake-Worker-Tests in `test/auth.test.mjs` erweitern (redeem, Ticket,
  Überspringen bei aktiver Lizenz).
- Gegenproben: Sicherheitsprüfungen absichtlich entfernen, und die Tests müssen dann fehlschlagen.
- Gegen Staging: Befehle in Discord und Einlösen im Launcher einmal von Hand durch den Betreiber.

## Dem Bauenden überlassen

- Aufteilung der Worker-Dateien, Testwerkzeug für den Worker (z. B. Vitest mit Miniflare oder node:test).
- Genaue Texte der Bot-Antworten und der Ticket-Nachricht (deutsch, kurz, im Ton von #faq).
- Wie `/key erstellen` mehrere Schlüssel darstellt (Codeblock, einer pro Zeile).
