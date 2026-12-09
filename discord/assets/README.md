# Nexus – Server-Assets

Bauen: `node discord/assets/build.mjs` (aus dem Repo-Root, rendert über den installierten Edge).
Ausgabe: `export/` – PNGs zum Hochladen, `export/svg/` die Quellen, `export/preview/` Kontrollbilder.

Sichtbare Bereiche (`SAFE` in `src/scenes.mjs`): Der Build misst Marke, Wasserzeichen und Schriftzug im gerenderten
Bild und bricht mit `E_SAFE_AREA` ab, wenn eins davon den Bereich verlässt, den Discord zeigt, oder zwei sich überlappen.

| Ziel | sichtbar | Grund |
|---|---|---|
| Icon | Kreis r 252 um die Mitte | Discord rundet das Icon |
| Banner | x 16–944, y 150–390 | angezeigt als breiter Streifen, oben und unten beschnitten |
| Einladungs-Hintergrund | x ≥ 700 | links liegen Server-Icon, Name und „Du wurdest eingeladen" |

- `preview/display.png` zeigt jedes Bild in Anzeigegröße und Beschnitt: Icon 32/48 px, Banner 960×240, Einladung 640×360 mit Textspalte und 640×200.
  `preview/preview.png` zeigt Emojis und Kanalliste.
- Die Schnittlinie skaliert mit der Marke (1,2 % ihrer Höhe, mindestens 3 px). Beim Icon ist sie auf 32 px Anzeige
  ausgelegt (8 px im Original) und läuft absichtlich bis an den Bildrand, der Kreis beendet sie; auf Banner und Splash endet sie frei im Bild.
- Ein PNG, dessen Pixel sich um höchstens 2 Stufen vom vorhandenen unterscheiden, wird nicht neu geschrieben. Edge rendert nicht bitgleich,
  so entstehen keine Scheinänderungen, die das Setup-Skript neu hochladen würde.

## Stil

| Token | Wert | Einsatz |
|---|---|---|
| Grund | `#05060A` | Flächen, Sticker-Platte |
| Akzent | `#E8202F` | Logo, roter Schnitt, das bedeutungstragende Detail im Emoji |
| Kontur | `#F2F2F4` | Linien, Schrift |
| Nebenton | `#8A8A93` | ruhige Nebenlinien, Splash-Schriftzug |

Emojis liegen auf einem 24er-Raster mit Strich 2, also genau 2 px bei 24 px Anzeige. Rollen-Icons sind seit dem
Redesign gefüllte Embleme auf demselben Raster: Discord zeigt sie mit 16–20 px neben dem Namen, dort zerfallen Linien.
Rot ist nur auf dem Teil, der die Bedeutung trägt. Vollständig rot sind nur `nx_fail` und `nx_ban`.
Sternenfeld nur auf Icon, Banner, Splash. Einziger Verlauf: der rote Schein.

## Emojis – feste Bedeutung

Jedes Emoji hat genau eine Bedeutung und wird nur dafür benutzt.

| Emoji | Bedeutung | Wo |
|---|---|---|
| `nx_ok` | Vorgang erfolgreich | Bot-Antwort bei Erfolg |
| `nx_fail` | Fehler, Vorgang abgebrochen | Bot-Antwort bei Fehler, Kopf von #fehlercodes. Nie dekorativ |
| `nx_warn` | Warnung, Eingriff nötig | Bot-Antwort bei `E_FW_MISMATCH` und vergleichbaren Zuständen |
| `nx_info` | Hinweis ohne Handlungsbedarf | Randnotizen in #faq, Ankündigungen |
| `nx_key` | Lizenzschlüssel (Eingabe, Einlösung) | Einlöse-Anleitung, Bot-Antwort auf `/redeem` |
| `nx_licence` | Lizenz als Zustand (Laufzeit, Stufe) | Lizenzstatus, Ablaufhinweise |
| `nx_device` | Rechner / HWID-Bindung | Gerätewechsel, `E_HWID_*` |
| `nx_firmware` | Firmware der Karte | Firmware-Hinweise, Flash-Anleitung |
| `nx_dma` | DMA-Karte (Hardware) | Hardware-Kanal, Kompatibilität |
| `nx_loader` | Der Launcher selbst | Loader-Kanal, Startanleitung |
| `nx_download` | Download einer Datei | #download, Release-Posts |
| `nx_changelog` | Änderungsverlauf | #changelog |
| `nx_status` | Dienststatus | #status |
| `nx_faq` | Häufige Frage | #faq-Überschrift |
| `nx_rules` | Regel | #regeln-Überschrift |
| `nx_ticket` | Support-Ticket | #tickets, Ticket-Bot |
| `nx_support` | Support-Kontakt (Mensch) | #support |
| `nx_log` | Logdatei / Diagnose | „Schick uns dein Log"-Anleitungen |
| `nx_esp` | Funktion ESP | Feature-Liste |
| `nx_aimbot` | Funktion Aimbot | Feature-Liste |
| `nx_radar` | Funktion Radar | Feature-Liste |
| `nx_chest` | Funktion Loot / Kisten | Feature-Liste |
| `nx_patch` | Spiel-Patch erschienen (Ziffer = Patch-Marke) | Patch-Meldungen in #status |
| `nx_ban` | Sperre ausgesprochen | Mod-Log |
| `nx_unban` | Sperre aufgehoben | Mod-Log |
| `nx_arrow` | Aufzählungszeichen | #faq, #regeln, #fehlercodes |
| `nx_nexus` | Die Marke selbst (rotes N) | Thema von #willkommen, Design-Seite |
| `nx_announce` | Ankündigung | Thema von #ankündigungen |
| `nx_cart` | Lizenz kaufen | Knopf „Lizenz kaufen", Kaufschritte |
| `nx_clock` | Laufzeit (befristet) | Laufzeiten 1 Tag bis 1 Monat |
| `nx_lifetime` | Laufzeit unbegrenzt | Lifetime |
| `nx_shield` | Geprüft, Integrität | Prüfsumme, Sicherheitshinweise |
| `nx_new` | Neu im Release | #changelog „Neu" |
| `nx_fix` | Behoben, Wartung | #changelog „Behoben", Status „Wartung" |
| `nx_bell` | Benachrichtigung (Ping-Rolle) | Onboarding, Rollenwahl |
| `nx_lock` | Privat, schließen | Knopf „Ticket schließen" |

Die zehn letzten kamen mit dem Redesign 2026-12 dazu (`discord/design/`), zusammen 36 von 50 Plätzen.
`setup.mjs` lädt alle 36 hoch (`EMOJI_NAMES` in `discord/setup/lib.mjs`).

Aufzählungen: `nx_arrow` als Zeichen, Zustands-Emojis nur dort, wo ein Zustand gemeint ist.
In einer Liste höchstens ein Emoji pro Zeile.

## Kanalnamen – Plattformgrenze

Discord erlaubt in Kanal- und Kategorienamen **nur Unicode-Emojis, keine Server-Emojis**.
`nx_*` kann also nicht im Kanalnamen stehen. Stattdessen:

- Das Kanalthema beginnt mit dem Emoji, z. B. `:nx_faq: Häufige Fragen zu Lizenz, Gerät und Loader`.
- In #faq, #regeln, #fehlercodes und #tickets beginnt der vom Bot gepostete und angeheftete Beitrag mit dem Emoji als Überschrift.
  Andere Kanäle bekommen keine Kopfnachricht.
- Die Kanalnamen selbst bleiben schlicht (`faq`, `regeln`, `fehlercodes`); das hält die Kanalliste ruhig.
  Wer optische Trennung im Namen will, kann Unicode-Zeichen wie `▸` voranstellen; das Skript ändert keine Namen.

## Auf den Server bringen

`discord/setup/setup.mjs` richtet alles über die Bot-API ein. Ohne `--apply` zeigt es nur den Plan.

```powershell
$env:DISCORD_BOT_TOKEN = '<bot token>'
node discord/setup/setup.mjs --post                 # Plan
node discord/setup/setup.mjs --post --show-content  # Plan mit vollem Text der Beiträge
node discord/setup/setup.mjs --post --apply         # ausführen
node discord/setup/setup.mjs --only topics --apply  # nur einen Teilschritt wiederholen
node discord/setup/setup.mjs --rollback             # Rücknahme planen
node discord/setup/setup.mjs --rollback --apply     # Rücknahme ausführen
```

| Schalter | Wirkung |
|---|---|
| `--apply` | führt den Plan aus; ohne ihn wird nur gelesen |
| `--post` | nimmt die Beiträge in #faq, #regeln, #fehlercodes, #tickets dazu |
| `--only a,b` | nur diese Kategorien: `images`, `emojis`, `stickers`, `roles`, `topics`, `posts` |
| `--rollback` | nimmt zurück, was in `applied.json` steht |
| `--show-content` | druckt die Beiträge vollständig |
| `--force-guild` | erlaubt eine andere Guild als den Nexus-Server |

| Umgebung | Zweck |
|---|---|
| `DISCORD_BOT_TOKEN` | Pflicht |
| `ERROR_CHANNEL_ID`, `FAQ_CHANNEL_ID`, `RULES_CHANNEL_ID`, `TICKET_CHANNEL_ID` | Zielkanal der Beiträge festlegen; sonst exakter Name, dann eindeutiges Namensmuster. Mehrdeutig heißt: übersprungen. Nur Text- und Ankündigungskanäle; eine ID auf Forum, Kategorie oder Sprachkanal bricht vor dem ersten Schreiben ab |
| `DOWNLOAD_CHANNEL_ID` | Kanal, auf den die Texte verlinken |
| `GUILD_ID` | nur mit `--force-guild`, sonst Abbruch vor dem ersten Request |

Ablauf und Absicherung:

- Vor dem ersten Request prüft das Skript Maße und Größe jeder PNG gegen die Tabelle unten und bricht mit
  `E_ASSET_SIZE` und Dateinamen ab.
- Der Plan zeigt die gewählten Kanäle, Rechte, Boost-Stufe und jeden Schritt mit Grund, falls er entfällt.
- Ein Kanalthema wird nur geschrieben, wenn das Emoji wirklich auf dem Server liegt; sonst `Emoji nx_x fehlt`.
- Jede Änderung landet sofort im Journal `applied.json`: angelegte Emoji- und Sticker-IDs, alte Themen,
  Message-IDs der Beiträge, gesetzte Bilder. Vorhandene Icons, Banner und Rollen-Icons werden vorher nach
  `backup/` gesichert, die Rücknahme stellt sie wieder her statt sie zu leeren.
  Fehlt eine Sicherung, bleibt das Bild stehen, der Lauf geht weiter und der Journal-Eintrag bleibt für später.
- **Journal und Sicherungen liegen außerhalb des Repos** in `%USERPROFILE%\nexus-discord-state\` (anderer Ort:
  Umgebungsvariable `NEXUS_SETUP_STATE_DIR`). Der Plan nennt den Pfad. So überleben sie Checkout, Worktree-Aufräumen und
  `git clean`; git ignoriert sie, falls doch eine Kopie im Repo landet. Ein altes `discord/setup/applied.json` samt
  `backup/` kopiert der erste Lauf mit `--apply` einmal dorthin (das Original bleibt). Den Ordner nicht löschen: ohne ihn
  weiß die Rücknahme nichts. Wer auf einem anderen Rechner weitermacht, kopiert den Ordner mit.
- Ein zweiter Lauf legt nichts doppelt an: Emojis und Sticker per Name, Beiträge werden bearbeitet statt neu gepostet.
- Jede Nachricht eines Beitrags endet mit einer Marke in Kleinschrift (`-# faq 1/2`). Ohne Journal findet das Skript
  seine Nachrichten nur über diese Marke; andere Nachrichten im Kanal, auch vom selben Bot, werden nie bearbeitet oder gelöscht.
- 429 wartet `retry_after` ab. 500/502/503/504 und Netzfehler werden bei lesenden und ändernden Requests mit Backoff
  wiederholt, beim Anlegen (POST) nicht blind: Dort liest das Skript erst nach, ob Emoji, Sticker oder Nachricht trotz
  Fehler entstanden ist, und übernimmt die ID statt ein Duplikat anzulegen.
- Tests: `node --test discord/setup/` (Einzelfunktionen und ein kompletter Lauf gegen einen simulierten Server).

Der Bot braucht „Server verwalten", „Ausdrücke erstellen", „Rollen verwalten", „Kanäle verwalten",
„Nachrichten senden", „Nachrichtenverlauf lesen" und „Nachrichten anheften" (angeheftet wird nur mit diesem Recht oder
„Administrator"); seine Rolle muss über Team und Tester stehen.
Die Rechte werden aus den Rollen berechnet, Kanal-Überschreibungen sieht der Plan nicht. „Administrator" zählt als alle Rechte.

**Ticket-Knopf in #tickets:** Mit `--post` setzt das Skript auch den Beitrag in #tickets (Kanal per `TICKET_CHANNEL_ID`
oder Name). Die letzte Nachricht trägt den Knopf „Ticket öffnen" (`custom_id: ticket:open`); der Worker antwortet darauf mit der
Wahl Lizenz kaufen / Support und legt einen privaten Thread an. Ein zweiter Lauf bearbeitet die Nachricht samt Knopf.
Damit die Tickets funktionieren, braucht der Bot drei weitere Rechte: „Private Threads erstellen", „In Threads senden" und
„Threads verwalten". Außerdem zieht ein privater Thread die Rollen Team und Admin nur über eine Erwähnung hinein; das geht,
wenn die Rolle erwähnbar ist oder der Bot „@everyone, @here und alle Rollen erwähnen" hat. Fehlt eines davon, nennt der Plan es
mit „Warnung", der Beitrag wird trotzdem gesetzt. Für Kanal-Überschreibungen von #tickets gilt dasselbe wie oben: nicht geprüft.

## Neuaufbau nach dem Redesign (`--redesign`)

Baut den Server nach `docs/superpowers/specs/2026-12-09-discord-redesign-proposal.md` um: Rollen (mit Kunde),
Emojis, Kategorien und Kanäle aus `discord/design/structure.mjs` mit Thema, Position und Rechten, Server-Bilder
und die angehefteten Beiträge aus `discord/design/embeds.mjs` als Embeds mit Kopfbild. Reihenfolge eines Laufs:
Rollen, Emojis, Sticker, Kanäle, Bilder, Beiträge, **zuletzt** alte Kanäle löschen (nur mit `--delete-old`).
Ohne `--apply` wird nur gelesen. Jeder Lauf nennt vorab in einer Zeile, welche Schritte schreiben („Schreibende
Schritte … (höchstens)"). Den Token liest das Skript wie oben aus `DISCORD_BOT_TOKEN` oder `worker/.dev.vars`.

**Kunde und COMMUNITY (Entscheidung 3):** „Kunde" vergibt das Team vorerst von Hand; #chat und #vorschläge sind für alle
Mitglieder offen, Kunde hat dort Leserecht wie überall. Die automatische Variante (Kunde-only) ist ein Schalter:
`KUNDE_AUTO = true` in `discord/design/structure.mjs`, danach denselben `--redesign`-Befehl erneut ausführen.

```powershell
# 1. Plan ansehen (ändert nichts). Zeigt auch, was mit --delete-old gelöscht würde.
node discord/setup/setup.mjs --redesign
node discord/setup/setup.mjs --redesign --delete-old           # Plan inklusive Löschliste, ändert ebenfalls nichts

# 2. Neu aufbauen, ohne etwas zu löschen. Alte Kanäle bleiben stehen („bleibt").
node discord/setup/setup.mjs --redesign --apply

# 3. Neu aufbauen und alte Kanäle löschen (Sicherung der Einstellungen vorher).
node discord/setup/setup.mjs --redesign --apply --delete-old
node discord/setup/setup.mjs --redesign --apply --delete-old --keep memes,1234567890   # diese Kanäle behalten
node discord/setup/setup.mjs --redesign --apply --delete-old --force-delete offtopic   # trotz aktiver Threads löschen

# 4. #download nachholen, sobald Adresse und Setup-Datei feststehen (nur der Beitrag-Schritt).
node discord/setup/setup.mjs --redesign --only posts --download-url https://… --download-file C:\Pfad\Nexus-Setup.exe
node discord/setup/setup.mjs --redesign --only posts --download-url https://… --download-file C:\Pfad\Nexus-Setup.exe --apply

# 5. Rücknahme (Grenzen unten)
node discord/setup/setup.mjs --rollback
node discord/setup/setup.mjs --rollback --apply
```

| Schalter | Wirkung |
|---|---|
| `--redesign` | Neuaufbau statt der alten Einrichtung; Schritte für `--only`: `roles`, `emojis`, `stickers`, `channels`, `images`, `posts`, `delete` |
| `--delete-old` | löscht mit `--apply` alle Kanäle und Kategorien, die nicht zum neuen Aufbau gehören, als letzten Schritt |
| `--keep a,b` | Kanäle oder Kategorien (Name oder ID), die nie gelöscht werden |
| `--force-delete a,b` | nur mit `--delete-old`: diese Kanäle trotz aktiver Threads löschen (hebt keinen anderen Schutz auf) |
| `--download-url`, `--download-file` | Adresse der Setup-Datei und die Datei selbst (Größe und SHA-256 werden daraus berechnet); auch `DOWNLOAD_URL`, `DOWNLOAD_FILE` |
| `--download-version` | Version im #download-Beitrag; Standard ist `version` aus `package.json`, auch `DOWNLOAD_VERSION` |

**Was übernommen wird:** Vorhandene Kanäle mit passendem Namen (auch `rules`, `general`, `logs` …; für #tickets jeder
Name mit „ticket") oder mit der ID aus `FAQ_CHANNEL_ID`, `RULES_CHANNEL_ID`, `ERROR_CHANNEL_ID`, `TICKET_CHANNEL_ID`,
`DOWNLOAD_CHANNEL_ID` werden umbenannt und verschoben statt neu angelegt; ihre ID und ihr Verlauf bleiben. So behält der
Worker sein `TICKET_CHANNEL_ID` (aus der Umgebung oder `[vars]` in `worker/wrangler.toml`). Der Regelkanal von Discord
wird zu 📕・regeln. Ein Präfix vor `・ | ┃ · │` zählt nur, wenn davor kein Buchstabe steht: `alt | regeln` ist nicht
#regeln. Bei zwei gleich guten Kandidaten nimmt das Skript keinen, legt neu an und löscht keinen der beiden.
Übernommene Kanäle behalten die Rechte von Rollen und Mitgliedern, die der Vorschlag nicht kennt; der Plan nennt sie
(„bleiben: Rechte für …"). Die alten Textbeiträge in #faq, #regeln, #fehlercodes und #tickets werden in die neue Form
bearbeitet (gleiche Nachricht, bleibt angeheftet), nicht doppelt gepostet. Rollen auf oder über der Bot-Rolle ändert,
sortiert und bebildert das Skript nie, auch nicht mit „Administrator" (Warnung im Plan).
Nach dem Lauf stehen `TICKET_CHANNEL_ID`, `TEAM_ROLE_ID` und `ADMIN_ROLE_ID` für `worker/wrangler.toml` in der Ausgabe.

**Absicherung beim Löschen:**

- Gelöscht wird nur mit `--apply --delete-old`, und erst als letzter Schritt: wenn laut Journal alle Rollen, Kategorien und
  Kanäle des neuen Aufbaus stehen. Sonst steht „Löschen verweigert, nichts gelöscht" mit der Liste dessen, was fehlt;
  derselbe Befehl setzt fort. Ohne `--delete-old` listet der Plan dieselben Kanäle mit „bleibt".
- Der Plan nennt jeden Kanal mit Typ, Kategorie und Inhalt: Nachrichten (bis 100 gezählt) bei Text-, Ankündigungs- und
  Sprachkanälen, Beiträge bei Foren und Medienkanälen, aktive Threads; sonst „Inhalt nicht gezählt".
- Vor dem ersten Löschen schreibt das Skript `backup/deleted-channels-<Zeit>.json` im Zustandsordner: Name, Typ, Thema,
  Kategorie, Position, Rechte, Slowmode, bei Sprachkanälen Bitrate. Ohne diese Datei wird nichts gelöscht.
- Nie gelöscht: Regel-, Community-Updates-, Systemnachrichten-, Sicherheits- und AFK-Kanal des Servers, der Kanal aus
  `TICKET_CHANNEL_ID`, Standardkanäle des Onboardings, AutoMod-Meldekanäle, jeder Kandidat einer unklaren Zuordnung,
  alles aus `--keep` und Kategorien, in denen so ein Kanal liegt. Kanäle mit Threads (aktiv oder archiviert, öffentlich
  oder privat, auch geschlossene Ticket-Threads und Forenbeiträge) nur mit `--force-delete`. Lassen sich die Threads eines
  Kanals nicht lesen (für archivierte private braucht der Bot „Threads verwalten"), bleibt er, auch mit `--force-delete`.
- Sind Onboarding oder AutoMod-Regeln nicht lesbar, löscht `--delete-old` gar nichts; der Plan nennt, welche Abfrage
  fehlschlug, und die Abhilfe (dem Bot „Server verwalten" geben).
- Über das Namensmuster „ticket" wird nur ein Kanal übernommen, den @everyone schon sieht (weder der Kanal noch seine
  Kategorie verbietet „Kanal ansehen"). Ein privater Kanal wie `ticket-logs` bleibt unverändert stehen, #tickets wird neu
  angelegt, der Plan nennt ihn. Genauer Name und `TICKET_CHANNEL_ID` übernehmen weiterhin.
  Discords eigene Kanäle und Kanäle aus dem Onboarding werden nie in einen für @everyone unsichtbaren Kanal (#team, #log) übernommen; ist der
  Systemnachrichten-Kanal schon unsichtbar, warnt der Plan. Rollen werden nie gelöscht, nur die vom Neuaufbau
  angelegten bei der Rücknahme.
- Gelöschte Kanäle stehen im Journal unter `deleted`.

**Grenzen der Rücknahme (`--rollback --apply`):**

- **Gelöschte Kanäle kommen nicht zurück.** Ihre Nachrichten sind weg; die Einstellungen stehen in der Sicherungsdatei
  und müssen bei Bedarf von Hand neu angelegt werden (neue ID).
- Vom Neuaufbau angelegte Kanäle, Kategorien und Rollen werden gelöscht, samt allem, was Mitglieder dort inzwischen geschrieben haben.
- Übernommene Kanäle bekommen Name, Thema, Kategorie, Position und Rechte von vorher zurück; gibt es die alte Kategorie
  nicht mehr, steht der Kanal ohne Kategorie da. Geänderte Rollen bekommen Farbe und „getrennt anzeigen" zurück,
  Icons aus `backup/`. Die Rollen-Reihenfolge wird nicht zurückgestellt.
- Die Beiträge werden gelöscht, auch die alten Textbeiträge, die in die neue Form bearbeitet wurden.

**Bedingungen:** Banner und Rollen-Icons brauchen Boost-Stufe 2, der Einladungs-Hintergrund Stufe 1. Darunter
überspringt das Skript sie mit einer Warnung, alles andere läuft; nach dem Boost denselben Befehl erneut ausführen.
Ankündigungskanäle brauchen die Server-Funktion NEWS, das Forum #vorschläge die Community-Funktion; sonst werden es
Textkanäle (Warnung). Neue Rollen entstehen ohne Icon, das Icon folgt als eigener Schritt; lehnt Discord es ab, bleibt
die Rolle. Der Bot braucht zusätzlich zu den Rechten oben „Kanäle verwalten" und „Rollen verwalten"; Discord lässt ihn in
Kanalrechten nur vergeben, was er selbst hat, fehlende Rechte nennt der Plan. Ein zweiter Lauf legt nichts doppelt an,
bearbeitet die Beiträge und lädt die Server-Bilder erneut hoch. Schlägt ein Schritt fehl, steht er mit ✗ in der Ausgabe,
das Journal ist aktuell und derselbe Befehl setzt fort.

## Dateien und Grenzen

| Datei | Größe | Discord-Grenze | Voraussetzung |
|---|---|---|---|
| `server/icon.png` | 512×512 | – | – |
| `server/banner.png` | 960×540 | – | Boost-Stufe 2 |
| `server/splash.png` | 1920×1080 | – | Boost-Stufe 1 (Einladungs-Hintergrund) |
| `roles/role_admin.png` (Krone), `role_team.png` (Schild), `role_kunde.png` (Stein), `role_tester.png` (Flasche) | 128×128, gefüllte Embleme | 256 KB | Boost-Stufe 2 |
| `emoji/nx_*.png` (36) | 128×128 | 256 KB | 50 statische Plätze ohne Boost |
| `brand/footer.png`, `brand/thumb.png` | 128×128, 256×256 | 512 KB (eigene Grenze) | Footer-Icon und Thumbnail der Embeds |
| `headers/*.png` (8) | 1200×300 | 512 KB (eigene Grenze) | Kopfbild über jedem angehefteten Beitrag, Sichtbereich wird wie beim Banner geprüft |
| `stickers/*.png` (5) | 320×320 | 512 KB | 5 Plätze ohne Boost |

Sticker-Tags (Pflichtfeld beim Hochladen): `logo` → 🔴, `laeuft` → ✅, `karte_fehlt` → ❌, `update` → 🔄, `support` → 🎧.

Die Emojis haben transparenten Grund und weiße Linien: auf dem dunklen Client ohne Rand, auf dem
hellen Theme fast unsichtbar. Der Server ist für das dunkle Theme gestaltet; Sticker stehen auf einer
eigenen dunklen Platte und funktionieren in beiden.

Schrift in Banner, Splash und Stickern ist Segoe UI und wird beim Build aus dem System geladen.
