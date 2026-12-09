# Discord-Server: Neuaufbau (Vorschlag)

Stand: 2026-12-09 · Status: **Vorschlag, wartet auf Freigabe durch den Betreiber**

Alles in diesem Dokument ist mein Vorschlag, soweit es nicht ausdrücklich als Vorgabe
(aus dem Lizenz-und-Ticket-Entwurf oder vom Betreiber) markiert ist. Auf dem Server ist noch nichts
geändert. Die Vorschau zeigt jeden Kanal und jeden Beitrag so, wie er in Discord aussehen soll:
`discord/design/preview.html` im Browser öffnen, Screenshots in `discord/design/preview/`.

| Teil | Datei |
|---|---|
| Kanäle, Rollen, Rechte (Daten) | `discord/design/structure.mjs` |
| Alle Bot-Beiträge als Embeds (Daten) | `discord/design/embeds.mjs` |
| Prüfung der Discord-Grenzen | `discord/design/embeds.test.mjs` (`node --test discord/design/`) |
| Vorschau erzeugen | `node discord/design/build-preview.mjs` |
| Bilder, Emojis, Embleme | `node discord/assets/build.mjs` → `discord/assets/export/` |

Vorschau: `preview.html` per Doppelklick öffnen. Links ist jeder Kanal anklickbar (auch die beiden
Ticket-Threads unter #tickets), ganz oben „Design-System" mit Farben, Bildern, Emblemen, Emojis und
Rechte-Tabelle. Jede Nachricht trägt eine Marke: angeheftet, Vorlage oder Worker-Antwort. Gelb
gestrichelt = Platzhalter. Kanal-Emojis zeigt die Vorschau in der Windows-Schrift; Discord zeichnet
sie leicht anders. Annahmen in den Texten, bitte prüfen: „Windows 10 oder 11, 64 Bit"; Version,
Größe und Prüfsumme im Download- und Changelog-Beispiel sind erfunden und werden beim Posten ersetzt.

## Ziel

Der Server hat zwei Aufgaben: **Lizenzen verkaufen** (per Ticket, Vorgabe aus
`2026-12-09-lizenzen-und-tickets-design.md`) und **Nutzer des Launchers unterstützen**. Jeder
Kanal dient einer davon; alles andere fällt weg. Gestaltung wie der Launcher: dunkler Grund, rotes
kursives N mit Schnitt, Rot nur als Akzent.

## Kanäle

Präfix: ein Unicode-Emoji und `・` (Discord erlaubt in Kanalnamen keine Server-Emojis). Gewählt sind
Emojis, die überwiegend rot, weiß oder grau sind, damit die Liste ruhig bleibt.

Zugriff: **lesen** = sehen, nicht schreiben · **schreiben** · **threads** = nur in eigenen privaten
Ticket-Threads schreiben · **verwalten** = schreiben und moderieren · — = unsichtbar.

| Kategorie | Kanal | Typ | Zweck | @everyone | Kunde | Team | Admin |
|---|---|---|---|---|---|---|---|
| NEXUS | `📌・willkommen` | Text | Erster Kanal: was Nexus ist, vier Schritte bis zum Start | lesen | lesen | lesen | verwalten |
| | `📕・regeln` | Text | Verbindliche Regeln mit Grund | lesen | lesen | lesen | verwalten |
| | `📣・ankündigungen` | Ankündigung | Neuigkeiten, von anderen Servern folgbar | lesen | lesen | lesen | verwalten |
| | `📈・status` | Text | Statustafel (wird bearbeitet) und Störungsmeldungen | lesen | lesen | lesen | verwalten |
| LAUNCHER | `💾・download` | Text | Aktuelle Version, SHA-256, **Preise** (Vorgabe: Preise nur hier) | lesen | lesen | lesen | verwalten |
| | `📝・changelog` | Ankündigung | Release-Notiz je Version | lesen | lesen | lesen | verwalten |
| HILFE | `❓・faq` | Text | Häufige Fragen nach Thema | lesen | lesen | lesen | verwalten |
| | `🧾・fehlercodes` | Text | Alle Codes aus `contract.json` | lesen | lesen | lesen | verwalten |
| | `🎫・tickets` | Text | Knopf „Ticket öffnen", private Threads (Vorgabe) | threads | threads | verwalten | verwalten |
| COMMUNITY | `💬・chat` | Text | Austausch in der Community, kein Support | schreiben | lesen | verwalten | verwalten |
| | `📮・vorschläge` | Forum | Ein Beitrag pro Idee, Tags durch das Team | schreiben | lesen | verwalten | verwalten |

COMMUNITY nach Entscheidung 3 (Kunde von Hand): offen für alle Mitglieder. Mit `KUNDE_AUTO = true`
gilt der ursprüngliche Vorschlag: @everyone —, Kunde schreiben.
| TEAM | `🛡️・team` | Text | Absprachen im Team | — | — | schreiben | verwalten |
| | `📋・log` | Text | AutoMod-Meldungen, später Worker-Protokoll | — | — | lesen | verwalten |

Rechte im Detail, die leicht falsch gesetzt werden:

- **#tickets:** @everyone darf *Nachrichten in Threads senden*, aber weder *Nachrichten senden* noch
  *Threads erstellen*. Team bekommt *Threads verwalten* und sieht damit alle privaten Ticket-Threads.
- **Bot-Rolle** in #tickets: *Private Threads erstellen*, *Nachrichten in Threads senden*,
  *Threads verwalten*, *Links einbetten*, *Dateien anhängen*; serverweit *Alle Rollen erwähnen*,
  damit Team und Admin nicht öffentlich erwähnbar sein müssen. Die Bot-Rolle steht über Team,
  Kunde und Tester (für Rollen-Icons und, falls entschieden, die Kunde-Rolle).
- Info-Kanäle: *Reaktionen hinzufügen* aus, damit die angehefteten Beiträge sauber bleiben.

Kein öffentlicher Hilfe-Kanal: Support läuft nur über Tickets (bestehende Regel). Keine
Sprachkanäle; bei Bedarf später ein Team-Sprachkanal.

## Rollen

Von oben nach unten. Rollen-Icons brauchen Boost-Stufe 2.

| Rolle | Farbe | Emblem | Getrennt anzeigen | Zweck |
|---|---|---|---|---|
| Nexus (Bot, verwaltet) | keine | – | nein | Bot-Rolle der Discord-App |
| **Admin** | `#E8202F` Markenrot | Krone, ganz rot | ja | Betreiber. `/key`, `/lizenz`, Servereinstellungen (Vorgabe) |
| **Team** | `#FF8A92` helles Rot | Schild weiß, roter Kern | ja | Tickets bearbeiten, erwähnt, darf schließen, keine Befehle (Vorgabe) |
| **Kunde** | `#F2F2F4` Markenweiß | Stein, Oberseite rot | ja | Hat eine Lizenz eingelöst; vorerst von Hand vergeben (neu, Entscheidung 3) |
| Tester | `#A3A3AD` Grau | Flasche, rote Füllung | nein | Bleibt wie bisher |
| Benachrichtigungen | keine | – | nein | Selbst gewählt im Onboarding, wird bei Ankündigung, Release, Störung erwähnt |

Keine eigene „Mitglied"-Rolle: @everyone ist Mitglied, und Discords Regel-Abfrage beim Beitritt
(*Mitgliedschaftsanforderungen*) sorgt dafür, dass niemand schreibt, ohne die Regeln bestätigt zu haben.

Embleme sind gefüllte Silhouetten statt Linien: Discord zeigt Rollen-Icons mit 16–20 px neben dem
Namen, dort zerfallen 2-px-Linien. Jedes Emblem hat eine eigene Umrissform und genau ein rotes Element.

## Bot-Beiträge

Alle Beiträge sind Embeds. Drei Arten:

- **angeheftet**: einmal vom Setup-Skript gepostet, danach bearbeitet statt neu gepostet;
- **Vorlage**: je Ereignis neu (Release, Ankündigung, Störung);
- **Antwort**: vom Worker als Interaktions-Antwort oder im Ticket-Thread.

| Kanal | Beitrag (`key` in `embeds.mjs`) | Art | Inhalt |
|---|---|---|---|
| #willkommen | `willkommen` | angeheftet | Kopfbild, vier Schritte, Betrugswarnung, Link-Knöpfe Regeln / Download / Lizenz kaufen |
| #regeln | `regeln` | angeheftet | 6 Regeln „Lizenz und Launcher", 4 „Miteinander", je mit Grund und Code |
| #ankündigungen | `ankuendigung` | Vorlage | Author-Zeile, Thumbnail, Ping an Benachrichtigungen, optional Knopf |
| #status | `status` | angeheftet | Statustafel: Anmeldung, Lizenzserver, Download, Spiel-Version, Launcher, Wartung |
| #status | `status-stoerung` | Vorlage | Störung mit „Seit", „Nächstes Update", „Was du tun kannst"; Farbe je Zustand |
| #download | `download` | angeheftet | Version, Datum, Größe, SHA-256, Voraussetzungen; zweites Embed „Lizenzen und Preise" |
| #changelog | `changelog` | Vorlage | Neu / Geändert / Behoben, Link-Knopf zum Download |
| #faq | `faq` | angeheftet | 13 Fragen in 4 Embeds: Kauf und Lizenz, Anmeldung, Hardware und Dateien, Support |
| #fehlercodes | `fehlercodes` | angeheftet | aus `loader/api/contract.json` erzeugt, 5 Gruppen, `E_NOT_IMPLEMENTED` ausgeblendet |
| #tickets | `tickets` | angeheftet | Laufzeiten, Ablauf in 4 Schritten, Knopf **Ticket öffnen** (`ticket:open`) |
| #tickets | `ticket-art` | Antwort, ephemer | „Worum geht es?" mit `ticket:kind:lizenz` / `ticket:kind:support` |
| Ticket-Thread | `ticket-lizenz`, `ticket-support` | Antwort | Erwähnt Team (und Admin bei Lizenz) im Inhalt, Knopf `ticket:close` |
| Ticket-Thread | `ticket-geschlossen`, `ticket-offen` | Antwort | Abschluss bzw. Hinweis auf vorhandenes Ticket |
| Befehle | `key-erstellt`, `lizenz-info`, `geraet-kontingent`, `keine-berechtigung` | Antwort, ephemer | Antworten auf `/key` und `/lizenz` |

Die Vorgaben aus dem Lizenz-Entwurf sind eingehalten: Laufzeiten 1 Tag, 3 Tage, 1 Woche, 1 Monat
(30 Tage), Lifetime; Laufzeit startet beim Einlösen; 2 Gerätewechsel in 30 Tagen; Preise nur in
#download; Klartext-Schlüssel nur in der ephemeren Admin-Antwort.

Die Kauf-Knöpfe `ticket:kind:lizenz` und `ticket:kind:support` sind mein Namensvorschlag; der
Entwurf nennt nur `ticket:open` und `ticket:close`.

## Visuelles System

### Farben

| Name | Hex | Embed-Leiste und Einsatz |
|---|---|---|
| Akzent | `#E8202F` | Einstieg (#willkommen), Kauf (#tickets, Preise, Lizenz-Ticket), Ankündigung, Ausfall, „Keine Berechtigung" |
| Graphit | `#4E5058` | Nachschlagen: Regeln, FAQ, Fehlercodes, Download, Changelog, Support-Ticket |
| Weiß | `#F2F2F4` | Erfolg, „Alle Dienste laufen", Schlüssel erstellt |
| Bernstein | `#E5B800` | Störung, Warnung (wie die Warnfarbe im Launcher) |
| Grau | `#8A8A93` | Wartung, Ticket geschlossen |
| Grund | `#05060A` | Bildgrund von Icon, Banner, Kopfbildern (wie der Launcher) |

### Regeln für Rot

- Pro Kanal ist höchstens ein Beitrag rot. Rot heißt „hier passiert etwas": kaufen, ankündigen,
  Ausfall, Fehler. Nachschlagen ist graphit.
- Ein roter Knopf pro Nachricht, nur für die Hauptaktion (Ticket öffnen, Lizenz kaufen). Dafür wird
  Discords Stil *Danger* (`#DA373C`) genutzt; der blaue Stil *Primary* passt nicht zur Marke.
  Alle anderen Knöpfe sind grau (*Secondary*) oder Links.
- Emojis: Rot nur auf dem Teil, der die Bedeutung trägt (bestehende Regel aus `discord/assets/README.md`).
- Grün gibt es nicht. „Läuft" ist weiß mit `nx_ok`, wie die Häkchen im Launcher.

### Typografie in Embeds

- **Titel:** Satzanfang groß, ohne Emoji, ohne Schlusspunkt, höchstens etwa 40 Zeichen.
- **Beschreibung:** ein bis zwei Sätze, die sagen, wozu der Beitrag da ist. Danach Inhalt.
- **Felder:** Feldname = kurze Überschrift oder die Frage/Regel selbst; Wert = ein bis drei Zeilen.
  Inline-Felder nur in vollen Dreierreihen (Laufzeiten, Statustafel, Lizenz-Info).
- **Fett** nur für Begriffe, die man auf dem Bildschirm wiederfindet (Knopf- und Menünamen, Stufen).
- `Code` für Fehlercodes, Schlüsselformat und Befehle; Codeblöcke nur für Schlüssel und Prüfsummen.
- Aufzählung mit `nx_arrow`, nummerierte Schritte mit **1** bis **4**; höchstens ein Emoji pro Zeile.
- Server-Emojis und Erwähnungen nur in Beschreibung und Feldwerten. Titel, Feldnamen, Author und
  Footer bleiben reiner Text (dort rendert Discord sie nicht zuverlässig). Der Test prüft das.
- Rollen-Erwähnungen stehen im `content` der Nachricht, nie im Embed: Im Embed pingen sie nicht.
- Zeiten als Discord-Zeitstempel (`<t:…:D>`, `<t:…:R>`), damit jeder seine Ortszeit sieht.
- Sprache: du, kurze Sätze, kein Füllwort, keine Versprechen zu Antwortzeiten.

### Footer, Author, Thumbnail, Kopfbild

- **Footer** auf jeder Nachricht, genau einmal (am letzten Embed): `Nexus · <Bereich>`, Icon
  `brand/footer.png` (dunkle Scheibe mit rotem N, wirkt bei 20 px). Vorlagen zeigen zusätzlich den
  Zeitstempel.
- **Kopfbild** (`headers/<kanal>.png`, 1200×300) als Bildanhang über jedem angehefteten Beitrag:
  Sternenhimmel, roter Schein, Marke mit Schnittlinie, Kanalname in Versalien. Gleiche Bildsprache
  wie Banner und Launcher. Als Anhang statt im Embed, damit es ohne Kartenrand in voller Breite steht.
- **Author-Zeile** nur bei Vorlagen (Release, Ankündigung, Störung), weil dort kein Kopfbild steht:
  „Nexus Launcher" bzw. „Nexus Status" mit dem Footer-Icon.
- **Thumbnail** (`brand/thumb.png`) nur dort, wo die Marke sonst fehlt: Ankündigung, Lizenz-Ticket.

### Bilder und Emojis

| Bild | Größe | Änderung |
|---|---|---|
| Server-Icon | 512×512 | unverändert (ist schon die Marke) |
| Banner | 960×540 | neu: Zeile „Launcher" mit rotem Strich unter dem Schriftzug |
| Einladungs-Hintergrund | 1920×1080 | unverändert |
| Rollen-Embleme | 128×128 | neu gezeichnet, gefüllt; neu: Kunde |
| Emojis | 128×128 | 10 neu (`nx_nexus`, `nx_announce`, `nx_cart`, `nx_clock`, `nx_lifetime`, `nx_shield`, `nx_new`, `nx_fix`, `nx_bell`, `nx_lock`), jetzt 36 von 50 Plätzen |
| Footer-Icon, Thumbnail, 8 Kopfbilder | 128, 256, 1200×300 | neu |

Alle Bilder kommen aus der vorhandenen Pipeline (`discord/assets/build.mjs`), die Sichtbereiche
von Banner und Kopfbildern werden beim Build gemessen, Maße und Dateigrößen prüft der Test.

## Servereinstellungen (Vorschlag)

- Community-Funktionen an (nötig für Ankündigungskanäle, Onboarding, Regel-Abfrage).
- Onboarding: eine Frage „Willst du bei Updates und Störungen erwähnt werden?" → Rolle Benachrichtigungen.
- Mitgliedschaftsanforderungen: Kurzfassung der Regeln bestätigen.
- Verifizierungsstufe *Mittel*, Filter für anstößige Medien *alle Mitglieder*,
  Standard-Benachrichtigung *nur @Erwähnungen*.
- AutoMod: Einladungslinks und Erwähnungs-Spam blockieren, Meldungen nach #log.
- Systemnachrichten (Beitritt, Boost) aus: Der Bot läuft ohne Gateway und kann nicht begrüßen; der
  Willkommen-Beitrag übernimmt das.

## Umsetzung (nach Freigabe)

Nichts davon ist in diesem Vorschlag gebaut; `discord/setup/` ist unverändert.

- `setup.mjs`: Beiträge als Embeds senden (`resolvePost` aus `embeds.mjs` mit Emoji-, Kanal- und
  Rollen-IDs), Kopfbild als Anhang, Footer-Icon als `attachment://footer.png` oder gehostete URL.
  Die Marke `-# faq 1/2` im Text entfällt sichtbar; das Skript erkennt seine Nachrichten dann am
  Footer-Text `Nexus · <Bereich>` plus Autor und Reihenfolge.
- `lib.mjs`: die 10 neuen Emojis in `EMOJI_NAMES`, `role_kunde` in `ROLE_ICONS`.
- Kanäle und Rollen anlegen bzw. umbenennen und Rechte setzen: neuer Schritt im Setup-Skript oder von
  Hand nach der Tabelle oben.
- Worker: Ticket- und Befehlsantworten aus denselben Daten (`TEMPLATES` und die `reply`-Beiträge).
  Bilder für Worker-Nachrichten am einfachsten vom Worker selbst ausliefern (`/brand/footer.png`),
  dann nutzen Setup und Worker dieselbe URL.

## Offene Entscheidungen

Nur, was der Betreiber festlegen muss:

1. **Preise und Download-Adresse.** #download braucht je Laufzeit einen Preis und die URL der
   Setup-Datei. Bis dahin stehen in der Vorschau gelb markierte Platzhalter.
2. **Boost-Stufe 2.** Banner und Rollen-Embleme zeigt Discord erst ab Stufe 2 (7 Boosts), den
   Einladungs-Hintergrund ab Stufe 1. Ohne Boost bleiben Embleme und Banner unsichtbar; alles andere
   funktioniert.
3. **Kunde-Rolle und Chat.** Vorschlag: Der Worker vergibt „Kunde" beim Einlösen und entzieht sie
   bei Ablauf (täglicher Cron), und #chat sowie #vorschläge sind nur für Kunden. Alternative: Rolle
   von Hand durch das Team, Chat für alle.
   **Entschieden (2026-12-09): die Alternative.** Das Team vergibt „Kunde" vorerst von Hand.
   #chat und #vorschläge sind für alle Mitglieder (@everyone) sichtbar und beschreibbar. Kunde
   bleibt als Rolle (Farbe, Emblem, getrennt angezeigt) und hat dort dieselben Leserechte wie in den
   übrigen Kanälen. Die automatische Variante ist ein Schalter: `KUNDE_AUTO = true` in
   `discord/design/structure.mjs`, danach `setup.mjs --redesign` erneut ausführen; der Worker muss die
   Rolle dann beim Einlösen vergeben und bei Ablauf entziehen (noch nicht gebaut).
4. **Name.** Der Server heißt „Nexus", der Launcher zeigt „N Launcher". Vorschlag: überall
   „Nexus", im Launcher-Titel „Nexus Launcher".
5. **Kanal-Präfixe.** Unicode-Emoji wie vorgeschlagen oder schlicht ohne Emoji (`willkommen`).
6. **Roter Hauptknopf.** Discords Stil *Danger* trägt die Markenfarbe, heißt aber eigentlich
   „gefährlich". Alternative: alle Knöpfe grau.
