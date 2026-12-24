import type { loadOrCreateHostIdentity } from '#auth/identity';
import { finishHostPairing, startHostPairing } from '#auth/pairing';
import type { createPairingState } from '#auth/pairing-window';
import type { openHostDatabase } from '#database/open';
import { buildHostCapabilities } from '#server/routes/status';
import { type DeviceIdentity, finishClientPake, startClientPake } from '@prism/sync';
import { expect } from 'vitest';

/** Runs both steps of PAKE pairing as a client would, returning where it stopped. */
export function runPakePairing(options: {
  clientIdentity: DeviceIdentity;
  code: string;
  db: ReturnType<typeof openHostDatabase>;
  deviceId: string;
  deviceName: string;
  hostIdentity: ReturnType<typeof loadOrCreateHostIdentity>;
  nowMs: number;
  state: ReturnType<typeof createPairingState>;
}) {
  const clientStart = startClientPake({
    clientFingerprint: options.clientIdentity.fingerprint,
    code: options.code,
    hostFingerprint: options.hostIdentity.spkiFingerprint,
  });

  const startOutcome = startHostPairing({
    db: options.db,
    hostIdentity: options.hostIdentity,
    nowMs: options.nowMs,
    peerFingerprint: options.clientIdentity.fingerprint,
    request: {
      clientPakeMessageBase64: Buffer.from(clientStart.message).toString('base64'),
      clientPublicKeyDerBase64: Buffer.from(options.clientIdentity.publicKeyDer).toString('base64'),
      deviceId: options.deviceId,
      deviceName: options.deviceName,
    },
    state: options.state,
  });
  if (startOutcome.kind !== 'ok') {
    return { kind: 'start-error' as const, outcome: startOutcome };
  }

  const verified = finishClientPake({
    hostConfirmMac: Buffer.from(startOutcome.response.hostConfirmMacBase64, 'base64'),
    hostMessage: Buffer.from(startOutcome.response.hostPakeMessageBase64, 'base64'),
    state: clientStart.state,
  });
  expect(verified.kind).toBe('verified');
  if (verified.kind !== 'verified') {
    throw new Error(verified.reason);
  }

  const finishOutcome = finishHostPairing({
    capabilities: buildHostCapabilities(options.hostIdentity, '0.20.3'),
    db: options.db,
    hostIdentity: options.hostIdentity,
    nowMs: options.nowMs,
    peerFingerprint: options.clientIdentity.fingerprint,
    request: {
      clientConfirmMacBase64: Buffer.from(verified.clientConfirmMac).toString('base64'),
      sessionId: startOutcome.response.sessionId,
    },
    state: options.state,
  });

  return { kind: 'finished' as const, outcome: finishOutcome };
}
