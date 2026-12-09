/**
 * probe-runner — hardware preflight orchestrator.
 *
 * Runs each DmaProbe step in order, reports progress via onCheck, and handles
 * the firmware-update flow including backup before flash and rollback on failure.
 * Fully testable with MockProbe; no hardware required for the happy path.
 */

import path from 'node:path';
import fs from 'node:fs';
import type { DmaProbe } from './probe';
import type { PreflightCheck, CheckId, Result } from '../types';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface FirmwareInfo {
  /** Version string loaded on the device right now. */
  currentVersion: string;
  /** Version string that would be flashed. */
  latestVersion: string;
  /** Absolute path to the new firmware binary. */
  latestPath: string;
  /** Human-readable changelog text, or empty string if unavailable. */
  changelog: string;
}

/**
 * Called when a firmware update is available.
 * Return true to proceed with the flash, false to abort.
 */
export type FirmwareConfirmFn = (info: FirmwareInfo) => Promise<boolean>;

export interface RunPreflightOptions {
  probe: DmaProbe;
  onCheck: (check: PreflightCheck) => void;
  /** Directory that holds the latest firmware binary and changelog. */
  buildDir: string;
  /**
   * Where to write firmware backups before flashing.
   * Must be a writable directory outside the ASAR — use FIRMWARE_BACKUP_DIR
   * from storage.ts (%LOCALAPPDATA%\Nexus\).
   */
  backupDir: string;
  /** Latest firmware version string expected by the server. */
  latestFirmwareVersion: string;
  /** Filename of the firmware binary inside buildDir. */
  firmwareBinaryName?: string;
  /** Called when an update is available; must return true to continue. */
  onFirmwareUpdate?: FirmwareConfirmFn;
  /**
   * Resume a failed preflight from this check instead of restarting at platform.
   * Checks before this id are emitted as 'pass' (skipped) without calling the probe.
   */
  resumeFrom?: CheckId;
}

// ── Step order ────────────────────────────────────────────────────────────────

const STEP_ORDER: CheckId[] = ['platform', 'dll', 'ftdi', 'leechcore', 'fpga', 'firmware'];

// ── Helpers ───────────────────────────────────────────────────────────────────

function passing(id: CheckId, label: string, detail: string): PreflightCheck {
  return { id, label, detail, status: 'pass' };
}

function failing(id: CheckId, label: string, detail: string): PreflightCheck {
  return { id, label, detail, status: 'fail' };
}

function running(id: CheckId, label: string): PreflightCheck {
  return { id, label, detail: 'Wird geprüft…', status: 'running' };
}

const LABELS: Record<CheckId, string> = {
  platform:   'Plattform',
  dll:        'Bibliotheken',
  ftdi:       'FTDI-Gerät',
  leechcore:  'LeechCore',
  fpga:       'FPGA',
  firmware:   'Firmware',
};

function readChangelog(buildDir: string): string {
  try {
    return fs.readFileSync(path.join(buildDir, 'firmware-changelog.txt'), 'utf8').trim();
  } catch {
    return '';
  }
}

/**
 * Writes the version string to firmware-backup.txt AND copies the installed
 * binary to firmware-backup.bin so rollback has an actual file to flash.
 */
function writeBackup(backupDir: string, currentVersion: string, buildDir: string): void {
  fs.mkdirSync(backupDir, { recursive: true });
  fs.writeFileSync(path.join(backupDir, 'firmware-backup.txt'), currentVersion, 'utf8');
  const existingBin = path.join(buildDir, `firmware-${currentVersion}.bin`);
  if (fs.existsSync(existingBin)) {
    fs.copyFileSync(existingBin, path.join(backupDir, 'firmware-backup.bin'));
  }
}

function readBackupVersion(backupDir: string): string | null {
  try {
    return fs.readFileSync(path.join(backupDir, 'firmware-backup.txt'), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

// ── Step timeout ──────────────────────────────────────────────────────────────

const STEP_TIMEOUT_MS  = 5_000;
const FLASH_TIMEOUT_MS = 120_000;

function timedStep<T>(p: Promise<T>, ms = STEP_TIMEOUT_MS): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('step-timeout')), ms)
    ),
  ]);
}

function stepTimeout(label: string): Result<void> {
  return { ok: false, error: { code: 'E_TIMEOUT', message: `Schritt "${label}" hat zu lange gedauert (${STEP_TIMEOUT_MS / 1000} s).` } };
}

// ── Double-call guard ─────────────────────────────────────────────────────────

let preflightRunning = false;

// ── Main entry ────────────────────────────────────────────────────────────────

export async function runPreflight(opts: RunPreflightOptions): Promise<Result<void>> {
  if (preflightRunning) {
    return { ok: false, error: { code: 'E_BUSY', message: 'Preflight läuft bereits. Bitte warten.' } };
  }
  preflightRunning = true;
  try {
    return await _runPreflight(opts);
  } finally {
    preflightRunning = false;
  }
}

async function _runPreflight(opts: RunPreflightOptions): Promise<Result<void>> {
  const {
    probe, onCheck, buildDir, backupDir,
    latestFirmwareVersion,
    firmwareBinaryName = 'firmware.bin',
    onFirmwareUpdate,
    resumeFrom,
  } = opts;

  const startIdx = resumeFrom !== undefined
    ? Math.max(0, STEP_ORDER.indexOf(resumeFrom))
    : 0;

  // step counter — incremented inside shouldRun(); skipped steps still increment.
  let step = 0;
  const shouldRun = (): boolean => step++ >= startIdx;

  // Step 1 — platform
  if (shouldRun()) {
    onCheck(running('platform', LABELS.platform));
    let plat: Result<void>;
    try { plat = await timedStep(probe.platform()); }
    catch { onCheck(failing('platform', LABELS.platform, 'Zeitüberschreitung.')); return stepTimeout(LABELS.platform); }
    if (!plat.ok) { onCheck(failing('platform', LABELS.platform, plat.error.message)); return plat; }
    onCheck(passing('platform', LABELS.platform, 'Windows x64 — OK'));
  } else {
    onCheck(passing('platform', LABELS.platform, 'Windows x64 — übersprungen'));
  }

  // Step 2 — DLLs
  if (shouldRun()) {
    onCheck(running('dll', LABELS.dll));
    let dlls: Result<void>;
    try { dlls = await timedStep(probe.dlls()); }
    catch { onCheck(failing('dll', LABELS.dll, 'Zeitüberschreitung.')); return stepTimeout(LABELS.dll); }
    if (!dlls.ok) { onCheck(failing('dll', LABELS.dll, dlls.error.message)); return dlls; }
    onCheck(passing('dll', LABELS.dll, 'ftd3xx.dll, leechcore.dll, vmm.dll — geladen'));
  } else {
    onCheck(passing('dll', LABELS.dll, '— übersprungen'));
  }

  // Step 3 — enumerate (FTDI device)
  if (shouldRun()) {
    onCheck(running('ftdi', LABELS.ftdi));
    let enumResult: Result<{ serial: string }>;
    try { enumResult = await timedStep(probe.enumerate()); }
    catch { onCheck(failing('ftdi', LABELS.ftdi, 'Zeitüberschreitung.')); return stepTimeout(LABELS.ftdi); }
    if (!enumResult.ok) { onCheck(failing('ftdi', LABELS.ftdi, enumResult.error.message)); return enumResult; }
    onCheck(passing('ftdi', LABELS.ftdi, `FTDI D3XX — Gerät gefunden (SN: ${enumResult.value.serial})`));
  } else {
    onCheck(passing('ftdi', LABELS.ftdi, '— übersprungen'));
  }

  // Step 4 — open (LeechCore)
  if (shouldRun()) {
    onCheck(running('leechcore', LABELS.leechcore));
    let openResult: Result<void>;
    try { openResult = await timedStep(probe.open()); }
    catch {
      try { await probe.close(); } catch { /* best effort — clean up stale handle before retry */ }
      onCheck(failing('leechcore', LABELS.leechcore, 'Zeitüberschreitung.'));
      return stepTimeout(LABELS.leechcore);
    }
    if (!openResult.ok) { onCheck(failing('leechcore', LABELS.leechcore, openResult.error.message)); return openResult; }
    onCheck(passing('leechcore', LABELS.leechcore, 'LeechCore — Handle geöffnet'));
  } else {
    onCheck(passing('leechcore', LABELS.leechcore, '— übersprungen'));
  }

  // Step 5 — FPGA init
  if (shouldRun()) {
    onCheck(running('fpga', LABELS.fpga));
    let fpga: Result<void>;
    try { fpga = await timedStep(probe.fpgaInit()); }
    catch { onCheck(failing('fpga', LABELS.fpga, 'Zeitüberschreitung.')); return stepTimeout(LABELS.fpga); }
    if (!fpga.ok) { onCheck(failing('fpga', LABELS.fpga, fpga.error.message)); return fpga; }
    onCheck(passing('fpga', LABELS.fpga, 'FPGA — initialisiert'));
  } else {
    onCheck(passing('fpga', LABELS.fpga, '— übersprungen'));
  }

  // Step 6 — firmware version + optional update
  if (shouldRun()) {
    onCheck(running('firmware', LABELS.firmware));
    let fwResult: Result<{ version: string }>;
    try { fwResult = await timedStep(probe.firmwareVersion()); }
    catch { onCheck(failing('firmware', LABELS.firmware, 'Zeitüberschreitung.')); return stepTimeout(LABELS.firmware); }
    if (!fwResult.ok) {
      onCheck(failing('firmware', LABELS.firmware, fwResult.error.message));
      return fwResult;
    }

    const { version: currentVersion } = fwResult.value;

    if (currentVersion === latestFirmwareVersion) {
      onCheck(passing('firmware', LABELS.firmware, `Firmware ${currentVersion} — aktuell`));
      return { ok: true, value: undefined };
    }

    const latestPath = path.join(buildDir, firmwareBinaryName);
    const info: FirmwareInfo = {
      currentVersion,
      latestVersion: latestFirmwareVersion,
      latestPath,
      changelog: readChangelog(buildDir),
    };

    if (!onFirmwareUpdate) {
      onCheck(passing('firmware', LABELS.firmware,
        `Firmware ${currentVersion} → ${latestFirmwareVersion} (Update verfügbar)`));
      return { ok: true, value: undefined };
    }

    const confirmed = await onFirmwareUpdate(info);
    if (!confirmed) {
      onCheck(failing('firmware', LABELS.firmware,
        `Firmware-Update abgelehnt. Version ${currentVersion} ist veraltet.`));
      return { ok: false, error: { code: 'E_FW_MISMATCH', message: 'Firmware-Update erforderlich. Bitte bestätige das Update.' } };
    }

    // Write version string + copy current binary BEFORE any writes to the device.
    try {
      writeBackup(backupDir, currentVersion, buildDir);
    } catch {
      onCheck(failing('firmware', LABELS.firmware, 'Firmware-Backup konnte nicht geschrieben werden.'));
      return { ok: false, error: { code: 'E_FW_FLASH', message: 'Firmware-Backup fehlgeschlagen. Flash abgebrochen.' } };
    }

    // Close device handle before writing — FTDI requires a clean release.
    let closeResult: Result<void>;
    try { closeResult = await timedStep(probe.close()); }
    catch { onCheck(failing('firmware', LABELS.firmware, 'Zeitüberschreitung beim Schließen des Geräts.')); return stepTimeout(LABELS.firmware); }
    if (!closeResult.ok) {
      onCheck(failing('firmware', LABELS.firmware, `Gerät konnte nicht geschlossen werden: ${closeResult.error.message}`));
      return { ok: false, error: { code: 'E_FW_FLASH', message: 'Gerät vor Flash nicht schließbar.' } };
    }

    onCheck({ id: 'firmware', label: LABELS.firmware,
      detail: `Firmware wird aktualisiert: ${currentVersion} → ${latestFirmwareVersion}…`, status: 'running' });

    let flashResult: Result<void>;
    try { flashResult = await timedStep(probe.flash(latestPath), FLASH_TIMEOUT_MS); }
    catch {
      try { await probe.reopen(); } catch { /* best effort */ }
      onCheck(failing('firmware', LABELS.firmware, `Flash-Zeitüberschreitung (${FLASH_TIMEOUT_MS / 1000} s).`));
      return { ok: false, error: { code: 'E_FW_FLASH', message: `Firmware-Flash hat zu lange gedauert (${FLASH_TIMEOUT_MS / 1000} s). Trenne das Gerät und versuche es erneut.` } };
    }

    if (!flashResult.ok) {
      onCheck({ id: 'firmware', label: LABELS.firmware,
        detail: 'Flash fehlgeschlagen. Rollback auf Backup-Version…', status: 'running' });

      const backupBinPath = path.join(backupDir, 'firmware-backup.bin');
      const backupVersion = readBackupVersion(backupDir);
      if (fs.existsSync(backupBinPath)) {
        let rollbackResult: Result<void>;
        try { rollbackResult = await timedStep(probe.flash(backupBinPath), FLASH_TIMEOUT_MS); }
        catch {
          try { await probe.reopen(); } catch { /* best effort */ }
          onCheck(failing('firmware', LABELS.firmware, 'Rollback-Zeitüberschreitung — Gerät ggf. unbrauchbar.'));
          return { ok: false, error: { code: 'E_FW_FLASH',
            message: 'Rollback hat zu lange gedauert. Trenne das Gerät und wende dich an den Support.' } };
        }
        try { await probe.reopen(); } catch { /* best effort */ }
        if (!rollbackResult.ok) {
          onCheck(failing('firmware', LABELS.firmware,
            'Flash fehlgeschlagen. Rollback ebenfalls fehlgeschlagen — Gerät ggf. unbrauchbar.'));
          return { ok: false, error: { code: 'E_FW_FLASH',
            message: 'Firmware-Flash fehlgeschlagen und Rollback nicht möglich. Trenne das Gerät und wende dich an den Support.' } };
        }
        onCheck(failing('firmware', LABELS.firmware,
          `Firmware-Flash fehlgeschlagen. Rollback auf ${backupVersion ?? 'Backup'} ausgeführt.`));
        return { ok: false, error: { code: 'E_FW_FLASH',
          message: `Firmware-Flash fehlgeschlagen. ${backupVersion ? `Rollback auf v${backupVersion} ausgeführt.` : 'Rollback ausgeführt.'}` } };
      } else {
        try { await probe.reopen(); } catch { /* best effort */ }
        onCheck(failing('firmware', LABELS.firmware,
          'Flash fehlgeschlagen. Kein Backup vorhanden — Rollback nicht möglich.'));
        return { ok: false, error: { code: 'E_FW_FLASH',
          message: 'Firmware-Flash fehlgeschlagen. Kein Backup vorhanden, Rollback nicht möglich.' } };
      }
    }

    // Flash succeeded — reopen device before verification.
    // A failure here is NOT a flash failure: the firmware is already written.
    // E_FPGA_INIT signals that the device needs a reconnect/reinit cycle.
    let reopenResult: Result<void>;
    try { reopenResult = await timedStep(probe.reopen()); }
    catch { onCheck(failing('firmware', LABELS.firmware, 'Zeitüberschreitung beim Wiederöffnen des Geräts.')); return stepTimeout(LABELS.firmware); }
    if (!reopenResult.ok) {
      onCheck(failing('firmware', LABELS.firmware, `Flash erfolgreich, Gerät konnte nicht wieder geöffnet werden: ${reopenResult.error.message}`));
      return { ok: false, error: { code: 'E_FPGA_INIT', message: 'Gerät nach Flash nicht wieder erreichbar. Trenne es, schließe es erneut an und starte die Prüfung.' } };
    }

    // Verify version — re-read firmware to confirm device reports expected version.
    let verifyResult: Result<{ version: string }>;
    try { verifyResult = await timedStep(probe.firmwareVersion()); }
    catch { onCheck(failing('firmware', LABELS.firmware, 'Zeitüberschreitung beim Lesen der Firmware-Version.')); return stepTimeout(LABELS.firmware); }
    if (!verifyResult.ok || verifyResult.value.version !== latestFirmwareVersion) {
      const actual = verifyResult.ok ? verifyResult.value.version : '?';
      onCheck(failing('firmware', LABELS.firmware,
        `Flash beendet, Firmware-Version stimmt nicht (erwartet: ${latestFirmwareVersion}, tatsächlich: ${actual}).`));
      return { ok: false, error: { code: 'E_FW_MISMATCH',
        message: `Firmware-Version nach Flash stimmt nicht überein (${actual} statt ${latestFirmwareVersion}).` } };
    }

    onCheck(passing('firmware', LABELS.firmware,
      `Firmware ${latestFirmwareVersion} — erfolgreich aktualisiert (verifiziert)`));
  } else {
    onCheck(passing('firmware', LABELS.firmware, '— übersprungen'));
  }

  return { ok: true, value: undefined };
}
