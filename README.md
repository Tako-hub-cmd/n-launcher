# N Launcher — Frontend

Sichere Electron-Launcher-Oberfläche. Nur Frontend — alle Daten kommen aus einem Mock-Modul (`src/mock/scenario.ts`). Kein Netzwerkzugriff, kein Backend.

## Schnellstart

```
npm install
npm run dev
```

---

## Sicherheitskapitel

### contextIsolation: true
Der Renderer-Prozess läuft vollständig isoliert vom Node.js-Kontext des Hauptprozesses. `window.bridge` enthält ausschließlich die explizit definierten IPC-Routen — kein Zugriff auf `require`, `process` oder andere Node-APIs.

### nodeIntegration: false
Node.js-APIs sind im Renderer-Prozess nicht verfügbar. Ein Skript, das in die Seite injiziert wird, kann keine Systembefehle ausführen.

### sandbox: true
Der Renderer läuft in einem Chromium-Sandbox-Prozess. Der Preload-Skript hat ausschließlich Zugriff auf `contextBridge` und `ipcRenderer` (von Electron explizit für Sandbox-Preloads freigegeben). Alle anderen Node-Module sind blockiert.

### webSecurity: true
Same-Origin-Policy und alle anderen Chromium-Websicherheitsmechanismen sind aktiv. `allowRunningInsecureContent: false` verhindert das Laden von HTTP-Ressourcen auf HTTPS-Seiten (nicht anwendbar hier, aber der Vollständigkeit halber gesetzt).

### Strikte CSP — kein unsafe-inline, keine CDNs
Die Content-Security-Policy wird auf zwei Ebenen durchgesetzt:

1. **Meta-Tag im HTML** (`src/renderer/index.html`):
   ```
   default-src 'self'; script-src 'self'; style-src 'self';
   img-src 'self' data:; font-src 'self'; connect-src 'none';
   object-src 'none'; base-uri 'self'; form-action 'self'
   ```

2. **Session-Header im Hauptprozess** (`src/main/main.ts`): Gleiche Direktive über `session.defaultSession.webRequest.onHeadersReceived`.

Wichtig: `connect-src 'none'` blockiert alle ausgehenden Netzwerkverbindungen aus dem Renderer. Kein Fetch, kein XHR, kein WebSocket.

### Navigation und neue Fenster blockiert
```typescript
win.webContents.on('will-navigate', (event, url) => {
  if (url !== win.webContents.getURL()) event.preventDefault();
});
win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
```
Jeder Versuch, aus dem Renderer zu navigieren oder ein neues Fenster zu öffnen, wird abgelehnt. Schützt vor Redirect-Angriffen via Payload.

### Schmale, typisierte Preload-Bridge
`src/main/preload.ts` exponiert ausschließlich namentlich aufgelistete IPC-Routen über `contextBridge.exposeInMainWorld`. Kein roher `ipcRenderer` wird weitergegeben. Jede Route ist einzeln typisiert; das globale `BridgeAPI`-Interface (in `src/types/index.ts`) erzwingt Typsicherheit auf beiden Seiten.

### Rahmenloses Fenster mit eigenem Titelleistenzug
`frame: false, transparent: true` entfernt den Systemrahmen. Der Titelleistenbereich verwendet `-webkit-app-region: drag`; Schaltflächen haben `-webkit-app-region: no-drag`. Verschieben über die Titelleiste ist damit möglich.

### Electron Fuses (beim Paketieren zu setzen)
Beim Paketieren mit `electron-builder` sollten folgende Fuses deaktiviert werden, um die Angriffsfläche zu minimieren:

```bash
npx @electron/fuses write \
  --app dist/win-unpacked/NLauncher.exe \
  RunAsNode=off \
  EnableNodeCliInspectArguments=off \
  EnableEmbeddedAsarIntegrityValidation=on \
  OnlyLoadAppFromAsar=on
```

| Fuse | Einstellung | Zweck |
|---|---|---|
| `RunAsNode` | off | Verhindert, dass die Electron-Binärdatei als Node.js-Interpreter missbraucht wird |
| `EnableNodeCliInspectArguments` | off | Deaktiviert `--inspect`/`--inspect-brk` Debugger-Flags |
| `EnableEmbeddedAsarIntegrityValidation` | on | Prüft ASAR-Integrität beim Start |
| `OnlyLoadAppFromAsar` | on | App kann nur aus ASAR-Archiv geladen werden |

### DevTools
DevTools sind nur aktiv wenn `app.isPackaged === false` (Entwicklungsmodus). Im Produktions-Build deaktiviert.

---

## Szenario-Anleitung (Entwicklermodus)

Beim Start im Entwicklungsmodus erscheint eine **DEV**-Schaltfläche unten rechts. Klick darauf öffnet das Szenario-Auswahlmenü.

| Szenario | Bildschirme | Endzustand |
|---|---|---|
| `success` | Splash → Login → Lizenz → Vorprüfung → Download → Bereit | ✓ Vollständiger Ablauf |
| `wrong-license` | Splash → Login → Lizenz | ✗ Fehler E001 |
| `expired` | Splash → Login → Lizenz | ✗ Fehler E002 |
| `wrong-hardware` | Splash → Login → Lizenz → Vorprüfung | ✗ Fehler E003 |
| `network-error` | … → Download | ✗ Fehler E004 |
| `preflight-fail` | … → Vorprüfung | ✗ Fehler E005 |

Jedes Szenario startet die Animation von vorn. Alle sieben Bildschirme sind so innerhalb von Sekunden erreichbar.

---

## Projektstruktur

```
src/
├── main/
│   ├── main.ts        — BrowserWindow, Sicherheitskonfiguration
│   ├── preload.ts     — contextBridge, typisierte IPC-Bridge
│   └── ipc.ts         — IPC-Handler, State-Push an Renderer
├── mock/
│   └── scenario.ts    — Zustandsmaschine, alle Szenarien
├── renderer/
│   ├── index.html     — CSP-Meta, 7 Bildschirme
│   ├── styles.css     — Gestaltung
│   └── app.ts         — Sternfeld, Bildschirmlogik, Event-Binding
└── types/
    └── index.ts       — Gemeinsame Typen (kein Node/Electron-Import)
```

## Build-Befehle

| Befehl | Beschreibung |
|---|---|
| `npm run build:main` | Hauptprozess TypeScript → `dist/main/` |
| `npm run build:renderer` | Renderer bündeln → `dist/renderer/bundle.js` |
| `npm run build:copy` | HTML + CSS nach `dist/renderer/` kopieren |
| `npm run build` | Alle drei Schritte |
| `npm run dev` | Build + `electron . --dev` |
