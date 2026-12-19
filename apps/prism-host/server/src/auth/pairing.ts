import type { LoadedHostIdentity } from '#auth/identity';
import {
  checkOpenWindow,
  lockWindowNow,
  type PairingState,
  prunePendingSessions,
  recordWindowFailure,
} from '#auth/pairing-window';
import { type HostDatabase, runHostTransaction } from '#database/open';
import {
  deleteRevokedPairedDevicesMatching,
  findPairedDeviceByFingerprint,
  findPairedDeviceById,
  insertPairedDevice,
  type PairedDeviceRecord,
} from '#repositories/paired-devices';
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

export type StartPairingOutcome =
  | { kind: 'ok'; response: PairingStartResponse }
  | { kind: 'error'; message: string; status: number };

export type FinishPairingOutcome =
  | { device: PairedDeviceRecord; kind: 'ok'; response: PairingFinishResponse }
  | { kind: 'error'; message: string; status: number };

function hasActiveDeviceConflict(
  db: HostDatabase,
  deviceId: string,
  publicKeyFingerprint: string,
): boolean {
  const byFingerprint = findPairedDeviceByFingerprint(db, publicKeyFingerprint);
  if (byFingerprint !== null && byFingerprint.revokedAtMs === null) {
    return true;
  }
  const byId = findPairedDeviceById(db, deviceId);
  return byId !== null && byId.revokedAtMs === null;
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
    return {
      kind: 'error',
      message: 'Pairing window locked after too many failed attempts.',
      status: 429,
    };
  }

  const publicKeyDer = decodeBase64Field(options.request.clientPublicKeyDerBase64);
  if (!publicKeyDer) {
    return { kind: 'error', message: 'Client public key is malformed.', status: 400 };
  }
  if (!fingerprintsEqual(fingerprintSpkiDer(publicKeyDer), options.peerFingerprint)) {
    return {
      kind: 'error',
      message: 'Client public key does not match the TLS client certificate.',
      status: 400,
    };
  }

  if (hasActiveDeviceConflict(options.db, options.request.deviceId, options.peerFingerprint)) {
    return {
      kind: 'error',
      message: 'This device is already registered with this host.',
      status: 409,
    };
  }

  const clientMessage = decodeBase64Field(options.request.clientPakeMessageBase64);
  if (!clientMessage) {
    const locked = recordWindowFailure(options.state, nowMs);
    return {
      kind: 'error',
      message: locked
        ? 'Pairing window locked after too many failed attempts.'
        : 'Client PAKE message is malformed.',
      status: locked ? 429 : 400,
    };
  }

  options.state.issuedStarts += 1;
  const pakeStep = respondHostPake({
    clientFingerprint: options.peerFingerprint,
    clientMessage,
    code: checked.window.code,
    hostFingerprint: options.hostIdentity.spkiFingerprint,
  });
  if (pakeStep.kind !== 'ok') {
    const locked = recordWindowFailure(options.state, nowMs);
    return {
      kind: 'error',
      message: locked ? 'Pairing window locked after too many failed attempts.' : pakeStep.reason,
      status: locked ? 429 : 400,
    };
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
    const locked = recordWindowFailure(options.state, nowMs);
    return {
      kind: 'error',
      message: locked
        ? 'Pairing window locked after too many failed attempts.'
        : 'Unknown or expired pairing session.',
      status: locked ? 429 : 403,
    };
  }

  const clientConfirmMac = decodeBase64Field(options.request.clientConfirmMacBase64);
  if (!clientConfirmMac) {
    const locked = recordWindowFailure(options.state, nowMs);
    return {
      kind: 'error',
      message: locked
        ? 'Pairing window locked after too many failed attempts.'
        : 'Client key confirmation is malformed.',
      status: locked ? 429 : 400,
    };
  }

  const verification = verifyHostPake({ clientConfirmMac, state: session.state });
  if (verification.kind !== 'verified') {
    const locked = recordWindowFailure(options.state, nowMs);
    return {
      kind: 'error',
      message: locked
        ? 'Pairing window locked after too many failed attempts.'
        : verification.reason,
      status: locked ? 429 : 403,
    };
  }

  const pairedDevice: PairedDeviceRecord = {
    deviceId: session.deviceId,
    lastSeenAtMs: nowMs,
    name: session.deviceName,
    pairedAtMs: nowMs,
    publicKeyFingerprint: session.clientFingerprint,
    revokedAtMs: null,
    role: session.role,
  };

  const commitError = runHostTransaction(
    options.db,
    (): { message: string; status: number } | null => {
      const recheck = checkOpenWindow(options.state, nowMs);
      if (recheck.kind !== 'open') {
        return { message: recheck.message, status: recheck.status };
      }
      if (hasActiveDeviceConflict(options.db, session.deviceId, session.clientFingerprint)) {
        return { message: 'This device is already registered with this host.', status: 409 };
      }
      deleteRevokedPairedDevicesMatching(options.db, {
        deviceId: pairedDevice.deviceId,
        publicKeyFingerprint: pairedDevice.publicKeyFingerprint,
      });
      insertPairedDevice(options.db, pairedDevice);
      options.state.activeWindow = consumePairingWindow(recheck.window, nowMs);
      options.state.pendingSessions.clear();
      return null;
    },
  );

  if (commitError) {
    return { kind: 'error', message: commitError.message, status: commitError.status };
  }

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
