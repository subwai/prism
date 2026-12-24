import { isPairingWindowOpen, openHostPairingWindow } from '#auth/pairing-window';
import { createFakeRouteHarness } from '#server/__tests__/fake-route';
import { authorizeHostRequest } from '#server/routes/router';
import {
  finishClientPake,
  generateDeviceIdentity,
  HOST_API_PATHS,
  HOST_API_VERSION,
  PRISM_HEADERS,
  startClientPake,
} from '@prism/sync';
import { describe, expect, it } from 'vitest';

const ownerIdentity = generateDeviceIdentity({ commonName: 'Owner Mac' });

describe('host router auth, API version gate, and pairing state callbacks', () => {
  it('enforces client certificates and paired status in authorizeHostRequest', () => {
    const harness = createFakeRouteHarness();
    try {
      expect(
        authorizeHostRequest(harness.context, {
          method: 'GET',
          path: HOST_API_PATHS.status,
          peerFingerprint: null,
        }),
      ).toBe(false);
      expect(
        authorizeHostRequest(harness.context, {
          method: 'POST',
          path: HOST_API_PATHS.pairingStart,
          peerFingerprint: ownerIdentity.fingerprint,
        }),
      ).toBe(true);
      expect(
        authorizeHostRequest(harness.context, {
          method: 'GET',
          path: HOST_API_PATHS.pairingStart,
          peerFingerprint: ownerIdentity.fingerprint,
        }),
      ).toBe(false);
      expect(
        authorizeHostRequest(harness.context, {
          method: 'GET',
          path: HOST_API_PATHS.status,
          peerFingerprint: ownerIdentity.fingerprint,
        }),
      ).toBe(false);

      harness.pairDevice({
        deviceId: 'owner-1',
        fingerprint: ownerIdentity.fingerprint,
        role: 'owner',
      });
      expect(
        authorizeHostRequest(harness.context, {
          method: 'GET',
          path: HOST_API_PATHS.status,
          peerFingerprint: ownerIdentity.fingerprint,
        }),
      ).toBe(true);
      expect(harness.seenDevices).toEqual(['owner-1']);
    } finally {
      harness.close();
    }
  });

  it('rejects unsupported API version headers with 426 Upgrade Required', async () => {
    const harness = createFakeRouteHarness();
    try {
      const tooNew = await harness.call({
        headers: { [PRISM_HEADERS.apiVersion]: '99' },
        method: 'GET',
        path: HOST_API_PATHS.status,
      });
      expect(tooNew.status).toBe(426);
      expect(tooNew.error).toContain('update Prism Host');

      const invalid = await harness.call({
        headers: { [PRISM_HEADERS.apiVersion]: '0' },
        method: 'GET',
        path: HOST_API_PATHS.status,
      });
      expect(invalid.status).toBe(426);
      expect(invalid.error).toContain('update Prism');

      const matching = await harness.call({
        headers: { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) },
        method: 'GET',
        path: HOST_API_PATHS.capabilities,
      });
      expect(matching.status).toBe(200);
      expect(matching.headers[PRISM_HEADERS.apiVersion]).toBe(String(HOST_API_VERSION));
    } finally {
      harness.close();
    }
  });

  it('notifies host state changes so pairingOpen turns false after PAKE finishes', async () => {
    const harness = createFakeRouteHarness();
    try {
      const window = openHostPairingWindow(harness.context.pairingState, {
        nowMs: harness.context.nowMs(),
        role: 'owner',
      });
      expect(isPairingWindowOpen(harness.context.pairingState, harness.context.nowMs())).toBe(true);

      const clientStart = startClientPake({
        clientFingerprint: ownerIdentity.fingerprint,
        code: window.formattedCode,
        hostFingerprint: harness.identity.spkiFingerprint,
      });
      const startRes = await harness.call({
        body: {
          clientPakeMessageBase64: Buffer.from(clientStart.message).toString('base64'),
          clientPublicKeyDerBase64: Buffer.from(ownerIdentity.publicKeyDer).toString('base64'),
          deviceId: 'owner-mac',
          deviceName: 'Owner MacBook',
        },
        method: 'POST',
        path: HOST_API_PATHS.pairingStart,
        peerFingerprint: ownerIdentity.fingerprint,
      });
      expect(startRes.status).toBe(200);
      const startBody = startRes.body as {
        hostConfirmMacBase64: string;
        hostPakeMessageBase64: string;
        sessionId: string;
      };

      const verified = finishClientPake({
        hostConfirmMac: Buffer.from(startBody.hostConfirmMacBase64, 'base64'),
        hostMessage: Buffer.from(startBody.hostPakeMessageBase64, 'base64'),
        state: clientStart.state,
      });
      expect(verified.kind).toBe('verified');
      if (verified.kind !== 'verified') {
        throw new Error(verified.reason);
      }

      const finishRes = await harness.call({
        body: {
          clientConfirmMacBase64: Buffer.from(verified.clientConfirmMac).toString('base64'),
          sessionId: startBody.sessionId,
        },
        method: 'POST',
        path: HOST_API_PATHS.pairingFinish,
        peerFingerprint: ownerIdentity.fingerprint,
      });
      expect(finishRes.status).toBe(200);
      expect(isPairingWindowOpen(harness.context.pairingState, harness.context.nowMs())).toBe(
        false,
      );
      expect(harness.stateChangedCount()).toBe(1);
    } finally {
      harness.close();
    }
  });
});
