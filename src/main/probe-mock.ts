/**
 * MockProbe — in-process DmaProbe implementation for unit tests and dev mode.
 *
 * Scenarios are driven by a ScenarioName string.  Every path that the real
 * FtdiProbe can hit is exercisable here without hardware.
 */

import type { DmaProbe } from './probe';
import { ok, fail } from './probe';
import type { Result } from '../types';

export type MockScenario =
  | 'happy'
  | 'no_device'          // enumerate fails — device not plugged in
  | 'fpga_error'         // fpgaInit fails — FPGA does not respond
  | 'firmware_outdated'  // firmwareVersion returns an old version; happy otherwise
  | 'firmware_rollback'  // firmware_outdated + flash always fails (triggers rollback path)
  | 'dll_missing';       // dlls() fails

function delay(ms = 120): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}

export class MockProbe implements DmaProbe {
  constructor(private scenario: MockScenario = 'happy') {}

  setScenario(s: MockScenario): void { this.scenario = s; }

  async platform(): Promise<Result<void>> {
    await delay();
    return ok(undefined);
  }

  async dlls(): Promise<Result<void>> {
    await delay();
    if (this.scenario === 'dll_missing') {
      return fail('E_DMA_NOT_FOUND', 'ftd3xx.dll nicht gefunden. Installiere die FTDI D3XX-Treiber.');
    }
    return ok(undefined);
  }

  async enumerate(): Promise<Result<{ serial: string }>> {
    await delay();
    if (this.scenario === 'no_device') {
      return fail('E_DMA_NOT_FOUND', 'Kein DMA-Gerät gefunden. Schließe das Gerät an und versuche es erneut.');
    }
    return ok({ serial: 'MOCK1234' });
  }

  async open(): Promise<Result<void>> {
    await delay();
    return ok(undefined);
  }

  async fpgaInit(): Promise<Result<void>> {
    await delay(300);
    if (this.scenario === 'fpga_error') {
      return fail('E_FPGA_INIT', 'FPGA konnte nicht initialisiert werden. Trenne das Gerät und schließe es erneut an.');
    }
    return ok(undefined);
  }

  async firmwareVersion(): Promise<Result<{ version: string }>> {
    await delay();
    if (this.scenario === 'firmware_outdated' || this.scenario === 'firmware_rollback') {
      return ok({ version: '1.0.0' });
    }
    return ok({ version: '2.1.4' });
  }

  async flash(_filePath: string): Promise<Result<void>> {
    await delay(800);
    if (this.scenario === 'firmware_rollback') {
      return fail('E_FPGA_INIT', 'Firmware-Flash fehlgeschlagen. Rollback wird ausgeführt.');
    }
    return ok(undefined);
  }

  async close(): Promise<Result<void>> {
    await delay();
    return ok(undefined);
  }

  async reopen(): Promise<Result<void>> {
    await delay();
    return ok(undefined);
  }
}
