# Discord-Neuaufbau: Werkzeug (Bericht)

Stand: 2026-12-09 · Branch `worktree-agent-a0997315f0530223d` · nichts davon ist gegen Discord gelaufen.

## Was gebaut ist

`discord/setup/setup.mjs --redesign` baut den Server nach dem freigegebenen Vorschlag
(`docs/superpowers/specs/2026-12-09-discord-redesign-proposal.md`) um. Es ist dasselbe Skript wie bisher, mit denselben
Regeln: Ohne `--apply` wird nur gelesen. Jede Änderung landet sofort in `applied.json`. `--only` wählt Schritte aus,
`--rollback` nimmt zurück. Den Token liest es aus `DISCORD_BOT_TOKEN` oder `worker/.dev.vars`.

Ein Lauf hat diese Reihenfolge:

1. **Alte Kanäle löschen** (`delete`): nur mit `--apply --delete-old`, nach einer Sicherung der Einstellungen.
2. **Rollen** (`roles`): Admin, Team, Kunde, Tester und Benachrichtigungen werden angelegt oder angepasst (Farbe,
   „getrennt anzeigen", Icon). Danach stellt der Schritt die Reihenfolge ein. Andere Rollen stehen im Plan mit „bleibt"
   und werden nie gelöscht.
3. **Emojis** (`emojis`): alle 36. Die Emojis, die Beiträge und Themen brauchen, kommen zuerst, falls die Plätze knapp
   werden. Danach die Sticker (`stickers`).
4. **Kategorien und Kanäle** (`channels`): aus `structure.mjs`, mit Thema (Server-Emoji), Position und Rechten nach der
   Zugriffstabelle. Der Bot bekommt in jedem Kanal eine eigene Freigabe.
5. **Server-Bilder** (`images`): Icon, Banner und Einladungs-Hintergrund. Vorhandene Bilder werden vorher nach
   `backup/` gesichert.
6. **Beiträge** (`posts`): die angehefteten Beiträge aus `embeds.mjs` (willkommen, regeln, tickets, download, faq,
   fehlercodes, status). Sie laufen über `resolvePost` mit echten Emoji-, Kanal- und Rollen-IDs. Kopfbild und
   Footer-Icon gehen als Anhang mit (multipart, `attachment://footer.png`). Der Bot heftet sie an und bearbeitet sie bei
   späteren Läufen an Ort und Stelle.

Einzelheiten:

- **Übernehmen statt neu anlegen:** Vorhandene Kanäle werden umbenannt und verschoben. Das Skript findet sie in dieser
  Reihenfolge: Journal, ID aus der Umgebung (`TICKET_CHANNEL_ID` usw.), Name, Alias (`rules`, `general`, `logs` …),
  dann Discords Regel- und Community-Updates-Kanal. Gibt es zwei Kandidaten, nimmt es keinen und meldet das. Die IDs
  bleiben dabei gleich, so behält der Worker sein `TICKET_CHANNEL_ID`. Nach dem Lauf stehen die IDs für
  `worker/wrangler.toml` in der Ausgabe.
- **Alte Textbeiträge:** Die Beiträge in #faq, #regeln, #fehlercodes und #tickets erkennt das Skript an der Marke
  `-# key i/n` oder am Journal. Es bearbeitet sie in die neue Embed-Form: Es bleibt dieselbe Nachricht, sie bleibt
  angeheftet, und es entsteht kein zweiter Beitrag. Ohne Journal erkennt es die neuen Beiträge am Footer
  `Nexus · <Bereich>` und am Kopfbild. Eine Störungsmeldung mit demselben Footer übernimmt es nie, und es löscht sie
  auch nie.
- **#tickets:** Der Knopf behält `custom_id: 'ticket:open'`. Er ist rot (Stil 4) und trägt das Emoji `nx_ticket`. Ein
  Test prüft das.
- **#download:** Ohne `--download-url` wird der Beitrag mit „NICHT GEPOSTET" und einem Hinweis übersprungen. Dasselbe
  gilt ohne `--download-file`, aus dem Größe und SHA-256 berechnet werden. Beide Werte gehen auch über `DOWNLOAD_URL`
  und `DOWNLOAD_FILE`. Alle anderen Beiträge laufen trotzdem. Die Version kommt aus `package.json`
  (`--download-version` überschreibt sie).
- **Boost:** Unter Stufe 2 überspringt das Skript Banner und Rollen-Icons, unter Stufe 1 den Einladungs-Hintergrund.
  Es nennt jeweils, was fehlt, und der Lauf scheitert daran nicht. Die Kunde-Rolle wird dann ohne Icon angelegt.
- **Community:** Ohne die Community-Funktion werden Ankündigungskanäle und das Forum zu Textkanälen. Der Plan warnt
  davor.
- **Rechteprüfung im Plan:**
  - „Kanäle verwalten", „Rollen verwalten", „Ausdrücke verwalten", „Server verwalten", „Nachrichten senden" und
    „Anheften".
  - Die Thread- und Erwähnungsprüfung aus Task 8, jetzt auch für Team und Admin, die erst angelegt werden.
  - Ob die Bot-Rolle über den Rollen steht, die er ändern soll.
  - Rechte, die der Bot nicht selbst hat. Discord lehnt Kanalrechte ab, die der Bot nicht besitzt. Solche Bits lässt
    das Skript weg und nennt sie im Plan.
- **Fehler und Grenzen:**
  - Bei 429 wartet das Skript `retry_after` ab.
  - Bei 5xx und Netzfehlern liest es vor einem neuen POST nach, ob das Objekt schon entstanden ist (`createOnce`, auch
    für Kanäle, Rollen und Beiträge).
  - Die Emoji-Plätze rechnet es aus.
  - Ein fehlgeschlagener Schritt steht mit ✗ in der Ausgabe, und der Lauf endet mit Exit 1. Das Journal ist aktuell,
    derselbe Befehl setzt fort und legt nichts doppelt an.
- **Merge:** master ist ohne Konflikte hereingemergt. Danach schlug ein vorhandener Test fehl: Mit dem neuen
  `contract.json` kam die doppelt so große #fehlercodes-Probe auf 6086 statt höchstens 6000 Zeichen. `pack()` maß die
  Platzhalter unaufgelöst. Es misst jetzt mit aufgelösten Platzhalter-Längen im ungünstigsten Fall. Die echten
  Beiträge teilen sich wie vorher auf (je eine Nachricht), die Vorschau bleibt gültig.

Neue und geänderte Dateien:

- `discord/setup/redesign.mjs` (reine Hilfsfunktionen: Zuordnung, Löschplan, Rechte, Nachrichtenaufbau)
- `discord/setup/setup.mjs` (Redesign-Schritte, gemeinsame Schritte herausgezogen, Rücknahme erweitert)
- `discord/setup/lib.mjs` (36 Emojis, Kunde-Icon, Kopf- und Markenbilder in der Prüfung, `parseArgs`)
- `discord/setup/journal.mjs` (Abschnitte `roles`, `channels`, `embeds`, `deleted`; alte Journale werden ergänzt)
- `discord/setup/fake-discord.mjs` (simulierter Discord-Server für die Tests)
- `discord/setup/setup.redesign.test.mjs`
- `discord/design/embeds.mjs` (`pack()`)
- `discord/assets/README.md` (Abschnitt „Neuaufbau nach dem Redesign")

## Befehle

```powershell
node discord/setup/setup.mjs --redesign --delete-old          # ZUERST: Plan inkl. Löschliste, ändert nichts
node discord/setup/setup.mjs --redesign                       # Plan ohne Löschen
node discord/setup/setup.mjs --redesign --apply               # aufbauen, nichts löschen
node discord/setup/setup.mjs --redesign --apply --delete-old  # aufbauen und alte Kanäle löschen
node discord/setup/setup.mjs --redesign --apply --delete-old --keep memes   # einzelne Kanäle behalten
node discord/setup/setup.mjs --redesign --only posts --download-url https://… --download-file C:\Pfad\Setup.exe --apply
node discord/setup/setup.mjs --rollback                       # Rücknahme planen
node discord/setup/setup.mjs --rollback --apply
```

Der erste Befehl ist ein reiner Plan, denn ohne `--apply` wird nichts geschrieben. Er zeigt, was gelöscht würde:

- jeden Kanal mit Typ, Kategorie und Zahl der Nachrichten (gezählt bis 100);
- die Rollen;
- die Emojis;
- die Kanäle mit ihren Rechten und den Feldern, die sich ändern;
- die Beiträge mit „bearbeiten" oder „neu" und ihren Knöpfen;
- alle Warnungen.

## Tests

`node --test discord/` ergibt **101 von 101 bestanden**. `node --test discord/setup/` ergibt 35 von 35 bestanden.

Neu in `discord/setup/setup.redesign.test.mjs` (gegen `fake-discord.mjs`, ohne Netz):

- `parseArgs`: Kategorien von `--redesign`, Werte, `--delete-old` nur mit `--redesign`, unbekannte Schalter.
- `plainName`, Rechte-Überschreibungen (#tickets, #chat, #team, Bot, weggelassene Bits).
- Zuordnung:
  - Name vor Alias, ID aus der Umgebung;
  - kein Raten bei zwei Kandidaten;
  - der Community-Updates-Kanal wird zu #log;
  - Pflichtkanäle stehen nie auf der Löschliste.
- `findByFooter` übernimmt keine spätere Störungsmeldung.
- **Probelauf:** Er sendet keinen einzigen schreibenden Request und legt kein Journal an. Er listet die 4 alten Kanäle
  und Kategorien mit Nachrichtenzahl und „bleibt". Mit `--delete-old` zeigt er die Löschschritte und schreibt
  ebenfalls nichts.
- **Ausführen ohne `--delete-old`:**
  - Kein Kanal wird gelöscht.
  - Alle 5 Kategorien und 13 Kanäle stehen je einmal in der richtigen Kategorie. #faq, #tickets, #regeln und
    #general→#chat sind übernommen (IDs bleiben). Ankündigungskanal und Forum haben den richtigen Typ.
  - Kunde ist angelegt (#F2F2F4, getrennt angezeigt, Icon), Benachrichtigungen auch. Member bleibt.
  - Die Rechte für #tickets, #chat, #team und den Bot stimmen.
  - Der Ticket-Beitrag hat den Knopf `ticket:open` mit Emoji-ID, die Anhänge `tickets.png` und `footer.png`, ist
    angeheftet und enthält Kanal-Erwähnungen. Kein Platzhalter bleibt unaufgelöst.
  - Die alte Text-FAQ ist in Embed-Form bearbeitet (gleiche ID, angeheftet), die Nachricht des Mitglieds bleibt.
  - #download ist ohne URL abgelehnt, der Rest ist gelaufen.
- **Zweiter Lauf:** Er legt nichts an und postet nichts neu. Kein Kanal-PATCH, der Ticket-Beitrag wird an Ort und Stelle
  bearbeitet, die Zahlen bleiben gleich.
- **`--delete-old`:**
  - Die Sicherung liegt vor jedem DELETE vor.
  - Gelöscht werden #offtopic, #Lounge und VOICE (Kanal vor Kategorie).
  - Diese bleiben: Regelkanal (übernommen), Community-Updates-Kanal (übernommen als #log), Systemkanal (unverändert),
    `--keep memes` und die Kategorie INFO, die den Systemkanal enthält.
  - Die Sicherungsdatei enthält Name, Thema, Position, Rechte, Kategorie und den Hinweis zu den Nachrichten.
  - #download wird mit URL, SHA-256 und Größe der Datei gepostet.
  - Danach die Rücknahme: Angelegte Kanäle und Rollen sind weg, übernommene stehen wieder wie vorher, Admin hat die alte
    Farbe. Gelöschte Kanäle werden als „nicht automatisch wiederherstellbar" gemeldet.
- **Niedrige Boost-Stufe:** Die Warnung nennt Banner, Einladungs-Hintergrund und Rollen-Icons (Admin, Team, Kunde,
  Tester). Banner und Icons werden nicht gesetzt, das Server-Icon schon, und der Lauf endet erfolgreich.
- **429 und Fehler:** Ein 429 beim Anlegen eines Kanals wird wiederholt, jeder Kanal entsteht genau einmal. Ein 400 beim
  Ticket-Beitrag erscheint als ✗ und führt zu Exit 1, das Journal ist vollständig. Der nächste Lauf ergänzt den Beitrag
  ohne Duplikate.
- Ein Journal einer anderen Guild führt zum Abbruch.

Der bestehende Ablauf-Test (alte Einrichtung, Ticket-Knopf, Warnungen) läuft unverändert weiter. Er zählt jetzt
`EMOJI_NAMES.length` statt 26 Emojis.

## Absicherung beim Löschen

1. Gelöscht wird nur mit `--apply` **und** `--delete-old`. `--delete-old` ohne `--redesign` lehnt das Skript ab.
2. Jeder Plan zeigt die vollständige Löschliste mit Typ, Kategorie und Nachrichtenzahl. Ohne `--delete-old` steht bei
   jedem Eintrag „bleibt: ohne --delete-old wird nichts gelöscht".
3. Vor dem ersten DELETE schreibt das Skript `backup/deleted-channels-<Zeit>.json`. Darin stehen Name, Typ, Thema,
   Kategorie, Position, Rechte, Slowmode und bei Sprachkanälen die Bitrate. Fehlt die Sicherung, verweigert jeder
   Löschschritt mit „Keine Sicherung geschrieben, nichts gelöscht". Plan, README und die Datei selbst sagen, dass
   Nachrichten nicht gesichert werden.
4. Nie gelöscht werden:
   - die Kanäle aus `rules_channel_id`, `public_updates_channel_id`, `system_channel_id` und `safety_alerts_channel_id`;
   - alles aus `--keep` (Name oder ID);
   - Kategorien, die einen dieser Kanäle enthalten;
   - alles, was dem neuen Aufbau zugeordnet ist.

   Regel- und Community-Updates-Kanal werden, wo sinnvoll, als #regeln bzw. #log übernommen. Der Systemkanal bleibt
   unverändert stehen, und der Plan sagt warum.
5. Kanäle löscht das Skript vor ihren Kategorien. Jede Löschung steht sofort im Journal unter `deleted`.
6. Rollen werden nie gelöscht, außer bei der Rücknahme die vom Neuaufbau selbst angelegten.
7. Beim Löschen von Beiträgen nimmt das Skript nur Nachrichten aus dem eigenen Journal oder mit der eigenen Marke, nie
   Nachrichten, die es nur am Footer erkannt hat.

## Bedenken

- **Nicht gegen das echte Discord getestet.** Die simulierte API ist nachgebaut. Diese Punkte sollte der erste echte
  Lauf bestätigen:
  - multipart-PATCH mit `attachments` (ersetzt die Anhänge);
  - `icon` beim Anlegen einer Rolle;
  - Typwechsel Text→Ankündigung;
  - der Endpunkt `PUT /channels/{id}/pins/{msg}` (Discord führt inzwischen auch `/messages/pins/`);
  - Kanalrechte mit dem neuen Bit „Nachrichten anheften".

  Empfehlung: erst `--redesign --apply` **ohne** `--delete-old`, auf dem Server prüfen, dann `--delete-old`.
- **#chat und #vorschläge sind zuerst für niemanden sichtbar außer Team und Admin.** Kunde wird von Hand vergeben, und
  #general wird als #chat übernommen. Bisherige Mitglieder sehen den Kanal also erst, wenn sie Kunde haben. Das folgt
  dem Vorschlag, wird aber auffallen. Wer #general nicht übernehmen will, benennt ihn vorher um und gibt den neuen
  Namen mit `--keep` an, sonst löscht `--delete-old` ihn. `--keep` allein verhindert die Übernahme nicht, es schützt
  nur vor dem Löschen.
- **Löschen zuerst**, wie entschieden: Bricht ein Lauf nach dem Löschen ab, ist der Server halb umgebaut. Derselbe
  Befehl setzt fort. Übernommene Kanäle aus gelöschten Kategorien stehen kurz ohne Kategorie da, bis der Kanal-Schritt
  läuft.
- **Neues #tickets:** Wird kein vorhandener Ticket-Kanal gefunden, ändert sich `TICKET_CHANNEL_ID`. Die Ausgabe nennt
  die neue ID, im Worker muss sie dann angepasst werden.
- **#download braucht mehr als die URL:** Ohne die Setup-Datei gäbe es keine echte Prüfsumme, deshalb verlangt das
  Skript auch `--download-file`. Die Version ist `package.json` (derzeit 1.0.0); dort heißt das Produkt noch
  „N Launcher" (offene Entscheidung 4 im Vorschlag).
- **Statustafel:** Das Skript setzt sie auf „Alle Dienste laufen" mit dem aktuellen Zeitpunkt und aktualisiert sie bei
  jedem Lauf. Später pflegt sie jemand anderes (Worker oder von Hand).
- **Zweiter Lauf:** Server-Bilder werden jedes Mal neu hochgeladen (wie bisher), Beiträge jedes Mal bearbeitet.
  Duplikate entstehen nicht.
- **Rücknahme:** Gelöschte Kanäle stellt sie nicht wieder her, die Rollen-Reihenfolge stellt sie nicht zurück.
  Angelegte Kanäle löscht sie samt dem, was Mitglieder dort inzwischen geschrieben haben.
- Die Nachrichtenzahl im Plan ist bei 100 gekappt („mindestens 100"). Der Plan stellt dafür eine Abfrage je alten
  Textkanal.
- Die alte Einrichtung (`--post` ohne `--redesign`) gibt es weiter. Nach dem Neuaufbau sollte sie nicht mehr laufen,
  sonst entstehen wieder Text-Themen und Textbeiträge.
- Die Server-Einstellungen aus dem Vorschlag macht das Skript nicht: Onboarding, Mitgliedschaftsanforderungen,
  AutoMod, Verifizierungsstufe und Systemnachrichten bleiben Handarbeit.
