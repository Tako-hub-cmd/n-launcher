# Nexus – Server-Assets

Bauen: `node discord/assets/build.mjs` (aus dem Repo-Root, rendert über den installierten Edge).
Ausgabe: `export/` – PNGs zum Hochladen, `export/svg/` die Quellen, `export/preview/` Kontrollbilder.

## Stil

| Token | Wert | Einsatz |
|---|---|---|
| Grund | `#05060A` | Flächen, Sticker-Platte |
| Akzent | `#E8202F` | Logo, roter Schnitt, das bedeutungstragende Detail im Emoji |
| Kontur | `#F2F2F4` | Linien, Schrift |
| Nebenton | `#8A8A93` | ruhige Nebenlinien, Splash-Schriftzug |

Emojis und Rollen-Icons liegen auf einem 24er-Raster mit Strich 2, also genau 2 px bei 24 px Anzeige.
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

Aufzählungen: `nx_arrow` als Zeichen, Zustands-Emojis nur dort, wo ein Zustand gemeint ist.
In einer Liste höchstens ein Emoji pro Zeile.

## Kanalnamen – Plattformgrenze

Discord erlaubt in Kanal- und Kategorienamen **nur Unicode-Emojis, keine Server-Emojis**.
`nx_*` kann also nicht im Kanalnamen stehen. Stattdessen:

- Kanalthema beginnt mit dem Emoji, z. B. `:nx_faq: Häufige Fragen zu Lizenz, Gerät und Loader`.
- Die angeheftete Kopfnachricht jedes Kanals beginnt mit dem Emoji als Überschrift.
- Die Kanalnamen selbst bleiben schlicht (`faq`, `regeln`, `fehlercodes`); das hält die Kanalliste ruhig.

## Auf den Server bringen

`discord/setup/setup.mjs` lädt alles über die Bot-API hoch. Ohne `--apply` zeigt es nur den Plan.

```powershell
$env:DISCORD_BOT_TOKEN = '<bot token>'
node discord/setup/setup.mjs
node discord/setup/setup.mjs --apply
node discord/setup/setup.mjs --apply --post-fehlercodes
```

Der Bot braucht „Server verwalten", „Ausdrücke erstellen/verwalten", „Rollen verwalten" und „Kanäle verwalten",
und seine Rolle muss über Team und Tester stehen. Was die Boost-Stufe nicht hergibt (Banner, Rollen-Icons),
wird übersprungen und im Plan begründet. Bereits vorhandene Emojis und Sticker gleichen Namens bleiben unangetastet.

## Dateien und Grenzen

| Datei | Größe | Discord-Grenze | Voraussetzung |
|---|---|---|---|
| `server/icon.png` | 512×512 | – | – |
| `server/banner.png` | 960×540 | – | Boost-Stufe 2 |
| `server/splash.png` | 1920×1080 | – | Boost-Stufe 1 (Einladungs-Hintergrund) |
| `roles/role_admin.png` (Krone), `role_team.png` (Schild), `role_tester.png` (Flasche) | 64×64 | 256 KB | Boost-Stufe 2 |
| `emoji/nx_*.png` (26) | 128×128 | 256 KB | 50 statische Plätze ohne Boost |
| `stickers/*.png` (5) | 320×320 | 512 KB | 5 Plätze ohne Boost |

Sticker-Tags (Pflichtfeld beim Hochladen): `logo` → 🔴, `laeuft` → ✅, `karte_fehlt` → ❌, `update` → 🔄, `support` → 🎧.

Die Emojis haben transparenten Grund und weiße Linien: auf dem dunklen Client ohne Rand, auf dem
hellen Theme fast unsichtbar. Der Server ist für das dunkle Theme gestaltet; Sticker stehen auf einer
eigenen dunklen Platte und funktionieren in beiden.

Schrift in Banner, Splash und Stickern ist Segoe UI und wird beim Build aus dem System geladen.
