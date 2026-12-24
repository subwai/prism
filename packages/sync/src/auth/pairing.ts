import type { DeviceRole } from '@prism/shared';
import { randomInt } from 'node:crypto';

/** Unambiguous characters (excluding 0/O and 1/I/L) for human-typed one-time pairing codes. */
const PAIRING_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/** Default duration (5 minutes) a pairing or setup window stays open. */
export const DEFAULT_PAIRING_TTL_MS = 5 * 60 * 1000;
/** The shortest and longest a pairing window can be asked to stay open. */
export const MIN_PAIRING_TTL_MS = 30 * 1000;
export const MAX_PAIRING_TTL_MS = 30 * 60 * 1000;
/** Default failed attempts before a pairing window locks out to block online guessing. */
export const DEFAULT_MAX_PAIRING_ATTEMPTS = 5;

export type PairingWindowStatus = 'open' | 'expired' | 'locked' | 'consumed' | 'closed';

/** Plain state of a host's active one-time setup or pairing window. */
export interface PairingWindowState {
  /** Normalized uppercase code without separators, kept private on the host. */
  code: string;
  createdAtMs: number;
  expiresAtMs: number;
  failedAttempts: number;
  /** Human-readable grouped code (for example `K7M9-P4X2`) shown on screen or in logs. */
  formattedCode: string;
  maxAttempts: number;
  /** Role granted to the device that completes this pairing window. */
  role: DeviceRole;
  status: Exclude<PairingWindowStatus, 'expired'>;
}

export interface OpenPairingWindowOptions {
  groupCount?: number;
  groupLength?: number;
  maxAttempts?: number;
  nowMs?: number;
  role: DeviceRole;
  ttlMs?: number;
}

/** Generates a random human-readable one-time setup or pairing code (default `XXXX-XXXX`). */
export function generatePairingCode(groupCount = 2, groupLength = 4): string {
  const groups: string[] = [];
  for (let groupIndex = 0; groupIndex < groupCount; groupIndex += 1) {
    let group = '';
    for (let charIndex = 0; charIndex < groupLength; charIndex += 1) {
      const alphabetIndex = randomInt(PAIRING_CODE_ALPHABET.length);
      group += PAIRING_CODE_ALPHABET[alphabetIndex] ?? '';
    }
    groups.push(group);
  }
  return groups.join('-');
}

/** Strips hyphens and whitespace and uppercases a user-entered pairing code. */
export function normalizePairingCode(rawCode: string): string {
  return rawCode.replaceAll(/[\s-]+/gu, '').toUpperCase();
}

/** Opens a new single-use pairing window with a fresh code, expiry time, and attempt cap. */
export function openPairingWindow(options: OpenPairingWindowOptions): PairingWindowState {
  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = options.ttlMs ?? DEFAULT_PAIRING_TTL_MS;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_PAIRING_ATTEMPTS;
  const formattedCode = generatePairingCode(options.groupCount, options.groupLength);
  return {
    code: normalizePairingCode(formattedCode),
    createdAtMs: nowMs,
    expiresAtMs: nowMs + ttlMs,
    failedAttempts: 0,
    formattedCode,
    maxAttempts,
    role: options.role,
    status: 'open',
  };
}

/** Returns the effective status of a pairing window at `nowMs`. */
export function getPairingWindowStatus(
  windowState: PairingWindowState,
  nowMs: number = Date.now(),
): PairingWindowStatus {
  if (windowState.status !== 'open') {
    return windowState.status;
  }
  if (nowMs >= windowState.expiresAtMs) {
    return 'expired';
  }
  if (windowState.failedAttempts >= windowState.maxAttempts) {
    return 'locked';
  }
  return 'open';
}

/** Records a failed pairing attempt and locks the window once the attempt cap is reached. */
export function recordPairingFailure(
  windowState: PairingWindowState,
  nowMs: number = Date.now(),
): PairingWindowState {
  if (getPairingWindowStatus(windowState, nowMs) !== 'open') {
    return windowState;
  }
  const failedAttempts = windowState.failedAttempts + 1;
  return {
    ...windowState,
    failedAttempts,
    status: failedAttempts >= windowState.maxAttempts ? 'locked' : 'open',
  };
}

/** Marks a pairing window consumed after a successful pairing so its code stops working at once. */
export function consumePairingWindow(
  windowState: PairingWindowState,
  nowMs: number = Date.now(),
): PairingWindowState {
  if (getPairingWindowStatus(windowState, nowMs) !== 'open') {
    return windowState;
  }
  return { ...windowState, status: 'consumed' };
}

/** Closes a pairing window immediately before it expires. */
export function closePairingWindow(windowState: PairingWindowState): PairingWindowState {
  if (windowState.status !== 'open') {
    return windowState;
  }
  return { ...windowState, status: 'closed' };
}
