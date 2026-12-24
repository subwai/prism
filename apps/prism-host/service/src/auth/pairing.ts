import type { LoadedHostIdentity } from '#auth/identity';
import {
  DEVICE_CONFLICT_MESSAGE,
  matchPairingDevice,
  savePairedDevice,
} from '#auth/pairing-devices';
import {
  checkOpenWindow,
  lockWindowNow,
  type PairingState,
  type PendingPakeSession,
  prunePendingSessions,
  recordWindowFailure,
} from '#auth/pairing-window';
import { type HostDatabase, runHostTransaction } from '#database/open';
import type { PairedDeviceRecord } from '#repositories/paired-devices';
import {
  consumePairingWindow,
  fingerprintsEqual,
  fingerprintSpkiDer,
  type HostCapabilities,
  type PairingFinishRequest,
  type PairingFinishResponse,
  type PairingStartRequest,
  type PairingStartResponse,
  respondHostPake,
  verifyHostPake,
} from '@prism/sync';
import { randomUUID } from 'node:crypto';

/** Maximum lifetime of a single start-to-finish PAKE handshake (1 minute). */
const PAKE_SESSION_TTL_MS = 60_000;

/** Why a step of pairing was refused, with the HTTP status to answer. */
interface PairingRefusal {
  kind: 'error';
  message: string;
  status: number;
}

export type StartPairingOutcome = { kind: 'ok'; response: PairingStartResponse } | PairingRefusal;

export type FinishPairingOutcome =
  | { device: PairedDeviceRecord; kind: 'ok'; response: PairingFinishResponse }
  | PairingRefusal;

const WINDOW_LOCKED: PairingRefusal = {
  kind: 'error',
  message: 'Pairing window locked after too many failed attempts.',
  status: 429,
};

/**
 * Counts a failed attempt against the pairing window, and answers `refusal`, or that the window
 * is locked if this was the last attempt it allows.
 */
function refuseAttempt(
  state: PairingState,
  nowMs: number,
  refusal: { message: string; status: number },
): PairingRefusal {
  return recordWindowFailure(state, nowMs) ? WINDOW_LOCKED : { kind: 'error', ...refusal };
}

function decodeBase64Field(encoded: string): Buffer | null {
  const trimmed = encoded.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const decoded = Buffer.from(trimmed, 'base64');
  return decoded.byteLength > 0 ? decoded : null;
}

/**
 * Handles step 1 of PAKE pairing (`POST /api/v1/pairing/start`). Requires an open pairing window
 * and a TLS client certificate whose public key matches the request payload.
 */
export function startHostPairing(options: {
  db: HostDatabase;
  hostIdentity: LoadedHostIdentity;
  nowMs?: number;
  peerFingerprint: string | null;
  request: PairingStartRequest;
  state: PairingState;
}): StartPairingOutcome {
  const nowMs = options.nowMs ?? Date.now();
  if (options.peerFingerprint === null) {
    return {
      kind: 'error',
      message: 'A client TLS certificate is required to pair.',
      status: 401,
    };
  }

  const checked = checkOpenWindow(options.state, nowMs);
  if (checked.kind !== 'open') {
    return checked;
  }

  // Every `/pairing/start` reply returns a `hostConfirmMac` that lets the caller check a code
  // guess locally. Cap total start challenges at `maxAttempts` so an attacker cannot test unlimited
  // guesses by abandoning before `/pairing/finish`.
  if (options.state.issuedStarts >= checked.window.maxAttempts) {
    lockWindowNow(options.state, nowMs);
    return WINDOW_LOCKED;
  }

  const keyProblem = checkClientKey(options.request, options.peerFingerprint);
  if (keyProblem) {
    return keyProblem;
  }

  const match = matchPairingDevice(options.db, options.request.deviceId, options.peerFingerprint);
  if (match.kind === 'conflict') {
    return { kind: 'error', message: DEVICE_CONFLICT_MESSAGE, status: 409 };
  }

  const clientMessage = decodeBase64Field(options.request.clientPakeMessageBase64);
  if (!clientMessage) {
    return refuseAttempt(options.state, nowMs, {
      message: 'Client PAKE message is malformed.',
      status: 400,
    });
  }

  options.state.issuedStarts += 1;
  const pakeStep = respondHostPake({
    clientFingerprint: options.peerFingerprint,
    clientMessage,
    code: checked.window.code,
    hostFingerprint: options.hostIdentity.spkiFingerprint,
  });
  if (pakeStep.kind !== 'ok') {
    return refuseAttempt(options.state, nowMs, { message: pakeStep.reason, status: 400 });
  }

  prunePendingSessions(options.state, nowMs);
  const sessionId = randomUUID();
  options.state.pendingSessions.set(sessionId, {
    clientFingerprint: options.peerFingerprint,
    deviceId: options.request.deviceId,
    deviceName: options.request.deviceName,
    expiresAtMs: Math.min(checked.window.expiresAtMs, nowMs + PAKE_SESSION_TTL_MS),
    role: checked.window.role,
    sessionId,
    state: pakeStep.state,
    windowId: checked.windowId,
  });

  return {
    kind: 'ok',
    response: {
      hostConfirmMacBase64: Buffer.from(pakeStep.hostConfirmMac).toString('base64'),
      hostFingerprint: options.hostIdentity.spkiFingerprint,
      hostId: options.hostIdentity.hostId,
      hostName: options.hostIdentity.name,
      hostPakeMessageBase64: Buffer.from(pakeStep.message).toString('base64'),
      sessionId,
    },
  };
}

/** Checks that the key a device sends is the one its connection uses, or says why not. */
function checkClientKey(
  request: PairingStartRequest,
  peerFingerprint: string,
): PairingRefusal | null {
  const publicKeyDer = decodeBase64Field(request.clientPublicKeyDerBase64);
  if (!publicKeyDer) {
    return { kind: 'error', message: 'Client public key is malformed.', status: 400 };
  }
  if (!fingerprintsEqual(fingerprintSpkiDer(publicKeyDer), peerFingerprint)) {
    return {
      kind: 'error',
      message: 'Client public key does not match the TLS client certificate.',
      status: 400,
    };
  }
  return null;
}

/**
 * Handles step 2 of PAKE pairing (`POST /api/v1/pairing/finish`). Verifies the client's
 * confirmation MAC, consumes the single-use pairing window, and persists the pinned device.
 */
export function finishHostPairing(options: {
  capabilities: HostCapabilities;
  db: HostDatabase;
  hostIdentity: LoadedHostIdentity;
  lanMacAddress?: string | null;
  nowMs?: number;
  peerFingerprint: string | null;
  request: PairingFinishRequest;
  state: PairingState;
}): FinishPairingOutcome {
  const nowMs = options.nowMs ?? Date.now();
  if (options.peerFingerprint === null) {
    return {
      kind: 'error',
      message: 'A client TLS certificate is required to complete pairing.',
      status: 401,
    };
  }

  const checked = checkOpenWindow(options.state, nowMs);
  if (checked.kind !== 'open') {
    options.state.pendingSessions.delete(options.request.sessionId);
    return checked;
  }

  const session = options.state.pendingSessions.get(options.request.sessionId);
  options.state.pendingSessions.delete(options.request.sessionId);

  if (
    !session ||
    session.windowId !== checked.windowId ||
    nowMs >= session.expiresAtMs ||
    !fingerprintsEqual(session.clientFingerprint, options.peerFingerprint)
  ) {
    return refuseAttempt(options.state, nowMs, {
      message: 'Unknown or expired pairing session.',
      status: 403,
    });
  }

  const clientConfirmMac = decodeBase64Field(options.request.clientConfirmMacBase64);
  if (!clientConfirmMac) {
    return refuseAttempt(options.state, nowMs, {
      message: 'Client key confirmation is malformed.',
      status: 400,
    });
  }

  const verification = verifyHostPake({ clientConfirmMac, state: session.state });
  if (verification.kind !== 'verified') {
    return refuseAttempt(options.state, nowMs, { message: verification.reason, status: 403 });
  }

  const commit = savePairing(options, session, nowMs);
  if (commit.kind === 'error') {
    return commit;
  }
  const pairedDevice = commit.device;

  return {
    device: pairedDevice,
    kind: 'ok',
    response: {
      capabilities: options.capabilities,
      hostFingerprint: options.hostIdentity.spkiFingerprint,
      hostId: options.hostIdentity.hostId,
      hostName: options.hostIdentity.name,
      hostPublicKeyDerBase64: options.hostIdentity.publicKeyDerBase64,
      lanMacAddress: options.lanMacAddress ?? null,
      role: pairedDevice.role,
    },
  };
}

/** Uses up the pairing window and saves the device, both or neither. */
function savePairing(
  { db, state }: { db: HostDatabase; state: PairingState },
  session: PendingPakeSession,
  nowMs: number,
): { device: PairedDeviceRecord; kind: 'ok' } | PairingRefusal {
  return runHostTransaction(db, () => {
    const recheck = checkOpenWindow(state, nowMs);
    if (recheck.kind !== 'open') {
      return recheck;
    }
    const match = matchPairingDevice(db, session.deviceId, session.clientFingerprint);
    if (match.kind === 'conflict') {
      return { kind: 'error', message: DEVICE_CONFLICT_MESSAGE, status: 409 };
    }
    const device = savePairedDevice(db, { match, nowMs, session });
    state.activeWindow = consumePairingWindow(recheck.window, nowMs);
    state.pendingSessions.clear();
    return { device, kind: 'ok' };
  });
}
