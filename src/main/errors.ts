/** Central table mapping every known error code to a user-facing sentence and recommendation. */
export interface ErrorEntry {
  message: string;
  recommendation: string;
}

export const ERROR_TABLE: Readonly<Record<string, ErrorEntry>> = {
  E_AUTH_CODE:       { message: 'Autorisierungsfehler bei Discord.',              recommendation: 'Melde dich erneut an.' },
  E_AUTH_STATE:      { message: 'CSRF-Schutz ausgelöst.',                         recommendation: 'Starte die Anmeldung erneut.' },
  E_AUTH_TIMEOUT:    { message: 'Anmeldung abgelaufen.',                          recommendation: 'Starte die Anmeldung erneut und bestätige im Browser innerhalb von 120 Sekunden.' },
  E_TOKEN_EXPIRED:   { message: 'Sitzung abgelaufen.',                            recommendation: 'Melde dich erneut an.' },
  E_GUILD_MISSING:   { message: 'Kein Mitglied des Discord-Servers.',             recommendation: 'Tritt dem Server bei und starte neu.' },
  E_GUILD_TIMEOUT:   { message: 'Zeitüberschreitung beim Server-Check.',          recommendation: 'Tritt dem Server bei und versuche es erneut.' },
  E_LICENCE_INVALID: { message: 'Ungültiger oder bereits eingelöster Schlüssel.', recommendation: 'Prüfe den Schlüssel und versuche es erneut.' },
  E_LICENCE_EXPIRED: { message: 'Lizenz abgelaufen.',                             recommendation: 'Verlängere die Lizenz oder löse einen neuen Schlüssel ein.' },
  E_LICENCE_REVOKED: { message: 'Lizenz widerrufen.',                             recommendation: 'Wende dich an den Support.' },
  E_HWID_MISMATCH:   { message: 'Lizenz an anderes Gerät gebunden.',              recommendation: 'Löse einen Gerätewechsel über den Support aus.' },
  E_HWID_QUOTA:      { message: 'Gerätewechsel-Kontingent aufgebraucht.',         recommendation: 'Wende dich an den Support.' },
  E_BANNED:          { message: 'Account gesperrt.',                              recommendation: 'Wende dich an den Support.' },
  E_RATE_LIMIT:      { message: 'Zu viele Anfragen.',                             recommendation: 'Warte einen Moment und versuche es erneut.' },
  E_DMA_NOT_FOUND:   { message: 'DMA-Gerät nicht gefunden.',                      recommendation: 'Prüfe die USB-Verbindung und starte neu.' },
  E_FPGA_INIT:       { message: 'FPGA konnte nicht initialisiert werden.',         recommendation: 'Trenne das Gerät, schließe es erneut an und versuche es erneut.' },
  E_CHECKSUM:        { message: 'Download-Prüfsumme ungültig.',                   recommendation: 'Prüfe deine Internetverbindung und lade erneut.' },
  E_INTEGRITY:       { message: 'Datei-Integrität verletzt.',                     recommendation: 'Installiere die Anwendung neu.' },
  E_TIMEOUT:         { message: 'Zeitüberschreitung.',                            recommendation: 'Prüfe deine Internetverbindung.' },
  E_INTERNAL:        { message: 'Interner Serverfehler.',                         recommendation: 'Bitte versuche es gleich noch einmal.' },
  E_NOT_IMPLEMENTED: { message: 'Funktion noch nicht implementiert.',              recommendation: 'Diese Funktion ist in der aktuellen Version noch nicht verfügbar.' },
  E_BUSY:            { message: 'Eine Prüfung läuft bereits.',                    recommendation: 'Bitte warten und dann erneut versuchen.' },
  E_FW_MISMATCH:     { message: 'Firmware-Version stimmt nicht überein.',         recommendation: 'Trenne das Gerät, schließe es erneut an und versuche es erneut.' },
  E_FW_FLASH:        { message: 'Firmware-Flash fehlgeschlagen.',                 recommendation: 'Trenne das Gerät, schließe es erneut an und versuche es erneut.' },
  E_FORBIDDEN:          { message: 'Keine Berechtigung für diese Aktion.',           recommendation: 'Wende dich an den Administrator.' },
  E_MANIFEST_SIGNATURE: { message: 'Manifest-Signatur ungültig.',                  recommendation: 'Starte die Anwendung neu oder installiere sie neu.' },
  E_PAYLOAD_VERSION:    { message: 'Payload-Version veraltet.',                    recommendation: 'Starte die Anwendung neu und aktualisiere den Launcher.' },
  E_TARGET_TIMEOUT:     { message: 'Ziel-Prozess nicht gestartet.',                recommendation: 'Starte DayZ_x64.exe und versuche es erneut.' },
  E_SESSION_LOST:       { message: 'Verbindung zum Payload unterbrochen.',          recommendation: 'Starte den Launcher neu.' },
  E_PAYLOAD_SIZE:       { message: 'Payload-Größe stimmt nicht überein.',           recommendation: 'Prüfe deine Internetverbindung und lade erneut.' },
  E_DISK_SPACE:         { message: 'Zu wenig freier Speicherplatz.',                recommendation: 'Gib mindestens 500 MB auf dem Systemlaufwerk frei und versuche es erneut.' },
  E_PLATFORM:           { message: 'Dieses System wird nicht unterstützt.',         recommendation: 'Der Launcher läuft nur unter Windows 10 oder 11 (64-Bit).' },
};

/** Returns the table entry for a code, or a generic fallback. */
export function lookupError(code: string): ErrorEntry {
  return ERROR_TABLE[code] ?? {
    message: 'Unbekannter Fehler.',
    recommendation: 'Starte die Anwendung neu oder wende dich an den Support.',
  };
}
