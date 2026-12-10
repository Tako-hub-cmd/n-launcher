// English texts for the error codes of loader/api/contract.json, for everything shown in Discord.
// contract.json stays as it is (the launcher reads its German texts); the HTTP API is not affected.
// The type import makes the compiler require exactly one entry per contract code.
import type contract from '../../../loader/api/contract.json';

export type ErrorCode = keyof typeof contract.error_codes;

export const ERRORS_EN: Record<ErrorCode, { message: string; recommendation: string }> = {
  E_AUTH_CODE:       { message: 'Discord sign-in failed.',                       recommendation: 'Please sign in again.' },
  E_AUTH_STATE:      { message: 'Sign-in was blocked for your safety.',          recommendation: 'Please start the sign-in again.' },
  E_AUTH_TIMEOUT:    { message: 'Sign-in timed out.',                            recommendation: 'Start the sign-in again and confirm in your browser within 120 seconds.' },
  E_TOKEN_EXPIRED:   { message: 'Your session has expired.',                     recommendation: 'Please sign in again.' },
  E_GUILD_MISSING:   { message: "You're not a member of the Discord server.",    recommendation: 'Join the server and restart.' },
  E_GUILD_TIMEOUT:   { message: 'The server check timed out.',                   recommendation: 'Join the server and try again.' },
  E_LICENCE_INVALID: { message: 'Invalid or already redeemed key.',              recommendation: 'Check the key and try again.' },
  E_LICENCE_EXPIRED: { message: 'Your license has expired.',                     recommendation: 'Renew your license or redeem a new key.' },
  E_LICENCE_REVOKED: { message: 'Your license has been revoked.',                recommendation: 'Please contact support.' },
  E_HWID_MISMATCH:   { message: 'This license is bound to another device.',      recommendation: 'Ask support for a device change.' },
  E_HWID_QUOTA:      { message: 'Device change limit reached.',                  recommendation: 'Please contact support.' },
  E_BANNED:          { message: 'Your account is banned.',                       recommendation: 'Please contact support.' },
  E_RATE_LIMIT:      { message: 'Too many requests.',                            recommendation: 'Wait a moment and try again.' },
  E_DMA_NOT_FOUND:   { message: 'DMA device not found.',                         recommendation: 'Check the USB connection and restart.' },
  E_FPGA_INIT:       { message: 'The FPGA could not be initialized.',            recommendation: 'Unplug the device, plug it back in and try again.' },
  E_CHECKSUM:        { message: 'Download checksum is invalid.',                 recommendation: 'Check your internet connection and download again.' },
  E_INTEGRITY:       { message: 'File integrity check failed.',                  recommendation: 'Please reinstall the app.' },
  E_TIMEOUT:         { message: 'The request timed out.',                        recommendation: 'Check your internet connection.' },
  E_INTERNAL:        { message: 'Something went wrong on our side.',             recommendation: 'Please try again in a moment.' },
  E_FW_MISMATCH:     { message: "Firmware version doesn't match.",               recommendation: 'Unplug the device, plug it back in and try again.' },
  E_FW_FLASH:        { message: 'Firmware flash failed.',                        recommendation: 'Unplug the device, plug it back in and try again.' },
  E_BUSY:            { message: 'A check is already running.',                   recommendation: 'Please wait, then try again.' },
  E_FORBIDDEN:       { message: "You don't have permission to do that.",         recommendation: 'Please contact an admin.' },
  E_NOT_IMPLEMENTED: { message: 'This feature is not available yet.',            recommendation: "It isn't part of the current version." },
  E_MANIFEST_SIGNATURE: { message: 'Manifest signature is invalid.',             recommendation: 'Restart the app or reinstall it.' },
  E_PAYLOAD_VERSION: { message: 'Payload version is outdated.',                  recommendation: 'Restart the app and update the launcher.' },
  E_TARGET_TIMEOUT:  { message: "The game process didn't start.",                recommendation: 'Start DayZ_x64.exe and try again.' },
  E_SESSION_LOST:    { message: 'Connection to the payload was lost.',           recommendation: 'Restart the launcher.' },
  E_PAYLOAD_SIZE:    { message: "Payload size doesn't match.",                   recommendation: 'Check your internet connection and download again.' },
  E_DISK_SPACE:      { message: 'Not enough free disk space.',                   recommendation: 'Free at least 500 MB on the system drive and try again.' },
  E_PLATFORM:        { message: "This system isn't supported.",                 recommendation: 'The launcher runs on Windows 10 or 11 (64-bit) only.' },
};

// The short English message for a code, as shown in Discord replies.
export function errorText(code: ErrorCode): string {
  return ERRORS_EN[code].message;
}
