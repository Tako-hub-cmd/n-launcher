import type { Result } from '../types';

// ── DmaProbe interface ────────────────────────────────────────────────────────

/**
 * Hardware abstraction for a DMA card.
 * All methods return a Result so callers never throw; errors carry an error code
 * that maps to the central ERROR_TABLE in errors.ts.
 *
 * enumerate() and firmwareVersion() carry additional payload on success.
 * flash() writes a firmware image to the FPGA; the path must already exist on disk.
 */
export interface DmaProbe {
  /** Check that the host OS and architecture are supported. */
  platform(): Promise<Result<void>>;
  /** Verify that all required native DLLs are loadable. */
  dlls(): Promise<Result<void>>;
  /** Find the FTDI device and return its serial number. */
  enumerate(): Promise<Result<{ serial: string }>>;
  /** Open a handle to the FTDI device. */
  open(): Promise<Result<void>>;
  /** Initialise the FPGA via JTAG. */
  fpgaInit(): Promise<Result<void>>;
  /** Read the currently loaded firmware version string. */
  firmwareVersion(): Promise<Result<{ version: string }>>;
  /** Write a firmware image at `filePath` to the FPGA. */
  flash(filePath: string): Promise<Result<void>>;
  /** Close the FTDI device handle. Must be called before flash(). */
  close(): Promise<Result<void>>;
  /** Reopen the FTDI device handle after close(). */
  reopen(): Promise<Result<void>>;
}

// ── Shared result helpers ─────────────────────────────────────────────────────

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = (code: string, message: string): Result<never> =>
  ({ ok: false, error: { code, message } });
