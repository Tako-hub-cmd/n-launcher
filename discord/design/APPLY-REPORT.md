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

## Nachbesserung nach dem Sicherheits-Review

Stand: 2026-12-09. Commits: `a5678e8` (Kunde-Entscheidung), `6b2e286` (Werkzeug und Tests), `4e97d26` (README).
`node --test discord/` ergibt 110 von 110, davon 20 in `discord/setup/setup.redesign.test.mjs`. Diese Fassung ersetzt
die Punkte oben, wo sie sich widersprechen: Löschen läuft jetzt zuletzt, #chat ist offen, angeheftet wird über
`/messages/pins/`. Weiterhin ist nichts gegen Discord gelaufen.

Jede Nummer entspricht dem Review-Punkt. In Klammern steht der Test, der den Punkt abdeckt.

**Kritisch**

1. **Löschen erst zuletzt, nur bei fertigem Aufbau.** Die Reihenfolge ist jetzt Rollen, Emojis, Sticker, Kanäle,
   Bilder, Beiträge, Löschen. Vor dem Löschen prüft ein Schritt anhand des Journals, ob er durchgelassen wird:
   - Jede Kategorie und jeder Kanal des Aufbaus trägt `done: true`, mit der passenden ID.
   - Jede Rolle hat eine ID.

   Fehlt etwas, endet der Schritt mit „Löschen verweigert, nichts gelöscht. Noch nicht fertig: …" (✗, Exit 1). Dann
   wird weder eine Sicherung geschrieben noch etwas gelöscht. Neue Rollen entstehen ohne `icon`; das Icon folgt als
   eigener Schritt über `roleIconRun`. Ein Kanal, der schon passt, aber noch nicht im Journal steht, wird ohne
   Discord-Aufruf vermerkt. `overwritesFor` verlangt eine Rolle nur noch, wenn es für sie eine Überschreibung setzt.
   (Test: „a rejected Kunde role refuses every deletion; a rejected icon never costs the role")
2. **Unklare Zuordnung wird nie gelöscht.** Haben mehrere Kanäle denselben Namen, landen alle Kandidaten unter „bleibt"
   mit „einer von mehreren Kandidaten für …". `--force-delete` hebt das nicht auf.

   `plainName` kennt jetzt auch `·` und `│` als Trenner. Ein Trenner schneidet aber nur ein Präfix ohne Buchstaben ab
   (Emoji, Symbol oder Nummer wie `01・`). Damit bleibt `alt | regeln` als `alt-regeln` stehen und passt nicht zu #regeln.

   Begründung: Eine falsche Übernahme benennt einen fremden Kanal um und vermischt seinen Verlauf. Zu wenige Treffer
   kosten dagegen nur einen neu angelegten Kanal. Der alte Kanal steht dann im Plan auf der Löschliste und lässt sich mit
   `--keep` oder einer ID aus der Umgebung retten. Alle anderen Folgen von Nicht-Buchstaben werden zu einem `-`.
   (Tests: „plainName …", „matching …", „ambiguous candidates against the server …")
3. **Ticket-Kanal und Threads.**
   - `TICKET_CHANNEL_ID` kommt aus der Umgebung oder aus `[vars]` und `[env.prod.vars]` in `worker/wrangler.toml`
     (derzeit leer). Dieser Kanal wird nie gelöscht.
   - #tickets übernimmt jetzt auch jeden Namen mit „ticket". Bei mehreren Treffern greift die Regel aus Punkt 2.
   - `GET /guilds/{id}/threads/active` wird gelesen. Ein Kanal mit aktiven Threads bleibt stehen, außer er ist in
     `--force-delete` genannt. Sind die Threads nicht lesbar, bleiben alle Text-, Ankündigungs-, Foren- und
     Medienkanäle stehen.
   - Der Plan zählt Nachrichten in Text-, Ankündigungs-, Sprach- und Bühnenkanälen. Bei Foren und Medienkanälen zählt
     er aktive und archivierte öffentliche Beiträge, dazu aktive Threads; sonst steht „Inhalt nicht gezählt".
   - Die Sicherungsdatei enthält den gezählten Inhalt.

   (Tests: „wrangler.toml …", „the worker ticket channel, active threads and forum posts …")
4. **Zustand außerhalb des Repos.** Journal und Sicherungen liegen standardmäßig unter
   `%USERPROFILE%\nexus-discord-state`; `NEXUS_SETUP_STATE_DIR` überschreibt das. Der Plan nennt den Pfad.
   - `.gitignore` ignoriert `discord/setup/applied.json`, `applied.json.tmp`, `backup/` und `nexus-discord-state/`.
   - Liegt noch ein Journal am alten Ort, liest der Plan es dort. `--apply` kopiert es samt `backup/` einmal an den
     neuen Ort; die alten Dateien bleiben.
   - Die README rät nicht mehr zum Committen, sondern dazu, den Ordner aufzuheben.

   (Test: „state directory …", Pfad im Dry-Run-Test)

**Wichtig**

5. **Rollen-Hierarchie.** Eine Rolle auf oder über der höchsten Bot-Rolle wird nicht geändert, nicht umsortiert und
   bekommt kein Icon, auch nicht mit Administrator. Dazu erscheint eine Warnung mit dem Hinweis, die Bot-Rolle
   hochzuziehen. Die Neusortierung nimmt nur Rollen unter dem Bot.
   (Test: „roles at or above the bot …")
6. **Anheften:** `PUT /channels/{id}/messages/pins/{msg}`, nur mit „Nachrichten anheften" oder Administrator.
   „Nachrichten verwalten" reicht nicht mehr; ohne das Recht wird mit einer Warnung nicht angeheftet. Die alte
   Einrichtung nutzt denselben Pfad.
   (Test: „pins need … ; announcements need the NEWS feature")
7. **Ankündigungskanäle** brauchen die Funktion `NEWS`. Fehlt sie, bleiben #ankündigungen und #changelog Textkanäle,
   mit Warnung. Das Forum braucht weiter `COMMUNITY`. (selber Test)
8. **Discords eigene Kanäle.**
   - System-, Regel-, Community-Updates-, Sicherheits- und AFK-Kanal werden nie gelöscht.
   - Sie werden nie in einen für @everyone unsichtbaren Kanal übernommen. Der Community-Updates-Kanal wird darum nicht
     mehr zu #log; #log wird neu angelegt.
   - Ist der Systemnachrichten-Kanal (oder ein anderer davon) für @everyone unsichtbar, nennt der Plan ihn mit Namen.
   - Standardkanäle des Onboardings und AutoMod-Meldekanäle werden gelesen und geschützt. Ist das nicht lesbar,
     erscheint eine Warnung.

   (Test: „Discord channels stay visible and undeleted …")
9. **Kunde-Entscheidung.** Der Schalter `KUNDE_AUTO = false` steht in `discord/design/structure.mjs`. #chat und
   #vorschläge geben @everyone `schreiben`; Kunde hat dort `lesen` wie in den anderen Kanälen und schreibt über
   @everyone. Mit `true` gilt wieder die Kunde-only-Variante. Entscheidung 3 im Vorschlag, die Kanaltabelle und
   `preview.html` sind angepasst.
   (Tests: „overwrites …", Apply-Test)
10. **Fremde Rechte bleiben.** Bei übernommenen Kanälen und Kategorien ersetzt das Skript nur die Überschreibungen für
    @everyone, Kunde, Team, Admin und den Bot. Alle anderen werden zusammengeführt statt gelöscht. Der Plan nennt sie,
    zum Beispiel „bleiben: Rechte für Rolle „Member", Mitglied 777".
    (Test: „adopted channels keep foreign overwrites …")

Außerdem nennt jeder Lauf vorab in einer Zeile, welche Schritte schreiben, zum Beispiel
„Schreibende Schritte in diesem Lauf (höchstens): Rollen 9, Emojis 36, …, Löschen 4". Ohne `--apply` heißt die Zeile
„Mit --apply schreibende Schritte". Reine Journal-Einträge zählen nicht mit.

**Weiter offen**

- Gegen das echte Discord ist weiterhin nichts geprüft. Unsicher sind vor allem:
  - der Endpunkt `/messages/pins/`;
  - die Lesbarkeit von Onboarding und AutoMod mit den Rechten des Bots;
  - archivierte Forenbeiträge;
  - multipart-PATCH und der Typwechsel Text→Ankündigung.
- Weil das Löschen zuletzt läuft, stehen alte und neue Kanäle während eines Laufs kurz nebeneinander.
- Archivierte Threads in Textkanälen werden nicht gezählt und gehen beim Löschen mit verloren. Die Sicherung nennt das.
- Der Dry-Run-Befehl, den der Betreiber zuerst ausführt, bleibt `node discord/setup/setup.mjs --redesign --delete-old`.

## Nachbesserung nach dem zweiten Review

Stand: 2026-12-09. Commit `0ef3b59`. `node --test discord/` ergibt 113 von 113, davon 23 in
`setup.redesign.test.mjs`, 3 davon neu. Weiterhin ist nichts gegen Discord gelaufen.

1. **Das Namensmuster legt keinen privaten Kanal offen.**
   - Die Suche nach „ticket" übernimmt nur Kanäle, die @everyone schon sieht. Weder der Kanal noch seine Kategorie darf
     für @everyone „Kanal ansehen" verbieten.
   - Ein unsichtbarer Treffer wie `ticket-logs` wird nicht angefasst und nie gelöscht. #tickets wird neu angelegt, und
     ein Hinweis nennt den Kanal.
   - Genauer Name und `TICKET_CHANNEL_ID` übernehmen wie bisher.
   - Gibt es neben dem unsichtbaren einen sichtbaren Treffer, wird der sichtbare übernommen.

   (Test: „the /ticket/ pattern never adopts a channel hidden from @everyone …")
2. **Archivierte Threads schützen wie aktive.** Für jeden Kanal, der gelöscht werden könnte, liest das Skript:
   - die aktiven Threads;
   - die archivierten öffentlichen;
   - bei Textkanälen die archivierten privaten, also geschlossene Ticket-Threads. Dafür braucht der Bot „Threads
     verwalten".

   Ein Kanal mit irgendeinem Thread wird nur mit `--force-delete` gelöscht. Sind die Threads nicht lesbar, ist der
   Kanal geschützt, auch mit `--force-delete`, und der Grund steht im Plan. Das gilt für eine fehlende Berechtigung
   ebenso wie für einen Fehler der API. Der Plan zeigt die Zahlen, etwa „Threads: 2 archiviert öffentlich, 1 archiviert
   privat"; bei Foren steht „N Beiträge (A aktiv)".
   (Test: „archived threads (public, private, forum) block deletion …")
3. **Onboarding und AutoMod scheitern geschlossen.**
   - Ist eines davon nicht lesbar, verweigert der Löschschritt mit „Löschen verweigert, nichts gelöscht". Der Plan
     nennt die fehlgeschlagene Abfrage und die Abhilfe: dem Bot „Server verwalten" geben.
   - Kanäle aus dem Onboarding werden nie in einen für @everyone unsichtbaren Kanal (#team, #log) übernommen.

   (Test: „unreadable onboarding or AutoMod refuses deletion …")

Offen bleibt: Bei mehr als 100 archivierten Threads zählt der Plan nur die erste Seite („mindestens"). Für den Schutz
reicht das, weil schon ein einziger Thread den Kanal schützt.
