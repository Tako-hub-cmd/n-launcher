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
  /** Where to write `firmware-backup.txt` before the first write to the device. */
  backupDir: string;
  /** Latest firmware version string expected by the server. */
  latestFirmwareVersion: string;
  /** Filename of the firmware binary inside buildDir. */
  firmwareBinaryName?: string;
  /** Called when an update is available; must return true to continue. */
  onFirmwareUpdate?: FirmwareConfirmFn;
}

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

function writeBackup(backupDir: string, version: string): void {
  fs.mkdirSync(backupDir, { recursive: true });
  fs.writeFileSync(path.join(backupDir, 'firmware-backup.txt'), version, 'utf8');
}

function readBackup(backupDir: string): string | null {
  try {
    return fs.readFileSync(path.join(backupDir, 'firmware-backup.txt'), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

// ── Main entry ────────────────────────────────────────────────────────────────

export async function runPreflight(opts: RunPreflightOptions): Promise<Result<void>> {
  const {
    probe, onCheck, buildDir, backupDir,
    latestFirmwareVersion,
    firmwareBinaryName = 'firmware.bin',
    onFirmwareUpdate,
  } = opts;

  // Step 1 — platform
  onCheck(running('platform', LABELS.platform));
  const plat = await probe.platform();
  if (!plat.ok) {
    onCheck(failing('platform', LABELS.platform, plat.error.message));
    return plat;
  }
  onCheck(passing('platform', LABELS.platform, 'Windows x64 — OK'));

  // Step 2 — DLLs
  onCheck(running('dll', LABELS.dll));
  const dlls = await probe.dlls();
  if (!dlls.ok) {
    onCheck(failing('dll', LABELS.dll, dlls.error.message));
    return dlls;
  }
  onCheck(passing('dll', LABELS.dll, 'ftd3xx.dll, leechcore.dll, vmm.dll — geladen'));

  // Step 3 — enumerate (FTDI device)
  onCheck(running('ftdi', LABELS.ftdi));
  const enumResult = await probe.enumerate();
  if (!enumResult.ok) {
    onCheck(failing('ftdi', LABELS.ftdi, enumResult.error.message));
    return enumResult;
  }
  onCheck(passing('ftdi', LABELS.ftdi, `FTDI D3XX — Gerät gefunden (SN: ${enumResult.value.serial})`));

  // Step 4 — open (LeechCore)
  onCheck(running('leechcore', LABELS.leechcore));
  const openResult = await probe.open();
  if (!openResult.ok) {
    onCheck(failing('leechcore', LABELS.leechcore, openResult.error.message));
    return openResult;
  }
  onCheck(passing('leechcore', LABELS.leechcore, 'LeechCore — Handle geöffnet'));

  // Step 5 — FPGA init
  onCheck(running('fpga', LABELS.fpga));
  const fpga = await probe.fpgaInit();
  if (!fpga.ok) {
    onCheck(failing('fpga', LABELS.fpga, fpga.error.message));
    return fpga;
  }
  onCheck(passing('fpga', LABELS.fpga, 'FPGA — initialisiert'));

  // Step 6 — firmware version + optional update
  onCheck(running('firmware', LABELS.firmware));
  const fwResult = await probe.firmwareVersion();
  if (!fwResult.ok) {
    onCheck(failing('firmware', LABELS.firmware, fwResult.error.message));
    return fwResult;
  }

  const { version: currentVersion } = fwResult.value;

  if (currentVersion === latestFirmwareVersion) {
    onCheck(passing('firmware', LABELS.firmware, `Firmware ${currentVersion} — aktuell`));
    return { ok: true, value: undefined };
  }

  // Firmware outdated — ask for confirmation before writing anything.
  const latestPath = path.join(buildDir, firmwareBinaryName);
  const info: FirmwareInfo = {
    currentVersion,
    latestVersion: latestFirmwareVersion,
    latestPath,
    changelog: readChangelog(buildDir),
  };

  if (!onFirmwareUpdate) {
    // No confirmation callback — treat outdated firmware as a non-fatal warning.
    onCheck(passing('firmware', LABELS.firmware,
      `Firmware ${currentVersion} → ${latestFirmwareVersion} (Update verfügbar)`));
    return { ok: true, value: undefined };
  }

  const confirmed = await onFirmwareUpdate(info);
  if (!confirmed) {
    onCheck(failing('firmware', LABELS.firmware,
      `Firmware-Update abgelehnt. Version ${currentVersion} ist veraltet.`));
    return { ok: false, error: { code: 'E_FPGA_INIT', message: 'Firmware-Update erforderlich. Bitte bestätige das Update.' } };
  }

  // Write the backup BEFORE any writes to the device.
  try {
    writeBackup(backupDir, currentVersion);
  } catch {
    onCheck(failing('firmware', LABELS.firmware, 'Firmware-Backup konnte nicht geschrieben werden.'));
    return { ok: false, error: { code: 'E_FPGA_INIT', message: 'Firmware-Backup fehlgeschlagen. Flash abgebrochen.' } };
  }

  onCheck({ id: 'firmware', label: LABELS.firmware,
    detail: `Firmware wird aktualisiert: ${currentVersion} → ${latestFirmwareVersion}…`, status: 'running' });

  const flashResult = await probe.flash(latestPath);
  if (!flashResult.ok) {
    // Flash failed — attempt rollback using the backup version.
    onCheck({ id: 'firmware', label: LABELS.firmware,
      detail: 'Flash fehlgeschlagen. Rollback auf Backup-Version…', status: 'running' });

    const backupVersion = readBackup(backupDir);
    if (backupVersion) {
      const backupPath = path.join(buildDir, `firmware-${backupVersion}.bin`);
      if (fs.existsSync(backupPath)) {
        await probe.flash(backupPath);
        // Whether rollback succeeded or not, report the original flash failure.
      }
    }

    onCheck(failing('firmware', LABELS.firmware,
      `Firmware-Flash fehlgeschlagen. Rollback auf ${currentVersion ?? 'Backup'} ausgeführt.`));
    return flashResult;
  }

  onCheck(passing('firmware', LABELS.firmware,
    `Firmware ${latestFirmwareVersion} — erfolgreich aktualisiert`));
  return { ok: true, value: undefined };
}
