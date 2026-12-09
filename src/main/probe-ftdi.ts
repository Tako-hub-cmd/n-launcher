/**
 * FtdiProbe — real hardware implementation using FTDI D3XX and LeechCore.
 * Stub: all methods return E_DMA_NOT_FOUND until native bindings are wired up.
 */

import type { DmaProbe } from './probe';
import { fail } from './probe';
import type { Result } from '../types';

const NOT_IMPL = (): Result<never> =>
  fail('E_NOT_IMPLEMENTED', 'FtdiProbe: native Bindings noch nicht eingebunden.');

export class FtdiProbe implements DmaProbe {
  async platform(): Promise<Result<void>> { return NOT_IMPL(); }
  async dlls(): Promise<Result<void>> { return NOT_IMPL(); }
  async enumerate(): Promise<Result<{ serial: string }>> { return NOT_IMPL(); }
  async open(): Promise<Result<void>> { return NOT_IMPL(); }
  async fpgaInit(): Promise<Result<void>> { return NOT_IMPL(); }
  async firmwareVersion(): Promise<Result<{ version: string }>> { return NOT_IMPL(); }
  async flash(_filePath: string): Promise<Result<void>> { return NOT_IMPL(); }
  async close(): Promise<Result<void>> { return NOT_IMPL(); }
  async reopen(): Promise<Result<void>> { return NOT_IMPL(); }
}
