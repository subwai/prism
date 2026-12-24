import type { DeviceRole } from '@prism/shared';
import {
  closePairingWindow,
  getPairingWindowStatus,
  type HostPakeState,
  openPairingWindow,
  type OpenPairingWindowOptions,
  type PairingWindowState,
  recordPairingFailure,
} from '@prism/sync';
import { randomUUID } from 'node:crypto';

/** Maximum concurrent in-flight PAKE sessions kept in memory per host. */
const MAX_PENDING_PAKE_SESSIONS = 16;

/** In-flight PAKE handshake waiting for `/api/v1/pairing/finish`. */
export interface PendingPakeSession {
  clientFingerprint: string;
  deviceId: string;
  deviceName: string;
  expiresAtMs: number;
  role: DeviceRole;
  sessionId: string;
  state: HostPakeState;
  windowId: string;
}

/** Mutable pairing state owned by a running Prism Host instance. */
export interface PairingState {
  activeWindow: PairingWindowState | null;
  activeWindowId: string | null;
  /** Number of PAKE start challenges issued during the current pairing window. */
  issuedStarts: number;
  pendingSessions: Map<string, PendingPakeSession>;
}

/** Creates an idle pairing state with no open pairing window. */
export function createPairingState(): PairingState {
  return {
    activeWindow: null,
    activeWindowId: null,
    issuedStarts: 0,
    pendingSessions: new Map(),
  };
}

/** Whether the host currently has an open, unexpired, unlocked pairing window. */
export function isPairingWindowOpen(state: PairingState, nowMs: number = Date.now()): boolean {
  if (!state.activeWindow) {
    return false;
  }
  return getPairingWindowStatus(state.activeWindow, nowMs) === 'open';
}

/**
 * Opens a fresh single-use pairing window, replacing any earlier window and discarding previous
 * in-flight PAKE handshakes.
 */
export function openHostPairingWindow(
  state: PairingState,
  options: OpenPairingWindowOptions,
): PairingWindowState {
  const windowState = openPairingWindow(options);
  state.activeWindow = windowState;
  state.activeWindowId = randomUUID();
  state.issuedStarts = 0;
  state.pendingSessions.clear();
  return windowState;
}

/** Closes the active pairing window early. Returns whether an open window was closed. */
export function closeHostPairingWindow(state: PairingState, nowMs: number = Date.now()): boolean {
  const wasOpen = isPairingWindowOpen(state, nowMs);
  if (state.activeWindow) {
    state.activeWindow = closePairingWindow(state.activeWindow);
  }
  state.pendingSessions.clear();
  return wasOpen;
}

/** Locks the active pairing window immediately and drops all pending PAKE sessions. */
export function lockWindowNow(state: PairingState, nowMs: number): void {
  if (!state.activeWindow) {
    return;
  }
  let current = state.activeWindow;
  while (getPairingWindowStatus(current, nowMs) === 'open') {
    current = recordPairingFailure(current, nowMs);
  }
  state.activeWindow = current;
  state.pendingSessions.clear();
}

/** Records one failed pairing attempt and returns whether the window is now locked. */
export function recordWindowFailure(state: PairingState, nowMs: number): boolean {
  if (!state.activeWindow) {
    return false;
  }
  state.activeWindow = recordPairingFailure(state.activeWindow, nowMs);
  const locked = getPairingWindowStatus(state.activeWindow, nowMs) === 'locked';
  if (locked) {
    state.pendingSessions.clear();
  }
  return locked;
}

/** Evicts expired sessions and keeps in-memory pending PAKE handshakes bounded. */
export function prunePendingSessions(state: PairingState, nowMs: number): void {
  for (const [sessionId, session] of state.pendingSessions) {
    if (nowMs >= session.expiresAtMs || session.windowId !== state.activeWindowId) {
      state.pendingSessions.delete(sessionId);
    }
  }
  while (state.pendingSessions.size >= MAX_PENDING_PAKE_SESSIONS) {
    const oldestKey = state.pendingSessions.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    state.pendingSessions.delete(oldestKey);
  }
}

/** Checks that an active pairing window is currently open, returning an HTTP error otherwise. */
export function checkOpenWindow(
  state: PairingState,
  nowMs: number,
):
  | { kind: 'open'; window: PairingWindowState; windowId: string }
  | { kind: 'error'; message: string; status: number } {
  if (!state.activeWindow || !state.activeWindowId) {
    return { kind: 'error', message: 'No pairing window is currently open.', status: 403 };
  }
  const status = getPairingWindowStatus(state.activeWindow, nowMs);
  switch (status) {
    case 'open': {
      return { kind: 'open', window: state.activeWindow, windowId: state.activeWindowId };
    }
    case 'locked': {
      return {
        kind: 'error',
        message: 'Pairing window locked after too many failed attempts.',
        status: 429,
      };
    }
    case 'consumed': {
      return { kind: 'error', message: 'This pairing code has already been used.', status: 403 };
    }
    case 'expired': {
      return { kind: 'error', message: 'The pairing window has expired.', status: 403 };
    }
    case 'closed': {
      return { kind: 'error', message: 'The pairing window is closed.', status: 403 };
    }
    // No default
  }
}
