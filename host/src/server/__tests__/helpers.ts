import {
  type DeviceIdentity,
  finishClientPake,
  HOST_API_PATHS,
  Http2SyncClient,
  PairingFinishResponseSchema,
  PairingStartResponseSchema,
  startClientPake,
} from '@prism/sync';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** Creates a temp directory and tracks it for cleanup in `afterEach`. */
export function makeTrackedTempDir(tempDirs: string[], prefix = 'prism-host-server-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** Removes all temp directories created during a test. */
export function cleanupTempDirs(tempDirs: string[]): void {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
}

/** Runs the full two-step PAKE pairing flow against a loopback Prism Host over HTTP/2. */
export async function pairClientOverHttp2(options: {
  clientIdentity: DeviceIdentity;
  code: string;
  deviceId: string;
  deviceName: string;
  origin: string;
  overrideHostFingerprint?: string;
}) {
  const pairingClient = await Http2SyncClient.connect({
    clientIdentity: options.clientIdentity,
    mode: { kind: 'pairing' },
    origin: options.origin,
  });
  try {
    const clientStart = startClientPake({
      clientFingerprint: options.clientIdentity.fingerprint,
      code: options.code,
      hostFingerprint: options.overrideHostFingerprint ?? pairingClient.peerFingerprint,
    });
    const startRes = await pairingClient.requestJson({
      body: {
        clientPakeMessageBase64: Buffer.from(clientStart.message).toString('base64'),
        clientPublicKeyDerBase64: Buffer.from(options.clientIdentity.publicKeyDer).toString(
          'base64',
        ),
        deviceId: options.deviceId,
        deviceName: options.deviceName,
      },
      method: 'POST',
      path: HOST_API_PATHS.pairingStart,
      schema: PairingStartResponseSchema,
    });

    const verified = finishClientPake({
      hostConfirmMac: Buffer.from(startRes.body.hostConfirmMacBase64, 'base64'),
      hostMessage: Buffer.from(startRes.body.hostPakeMessageBase64, 'base64'),
      state: clientStart.state,
    });
    if (verified.kind !== 'verified') {
      return {
        kind: 'client-pake-failed' as const,
        reason: verified.reason,
        sessionId: startRes.body.sessionId,
      };
    }

    const finishRes = await pairingClient.requestJson({
      body: {
        clientConfirmMacBase64: Buffer.from(verified.clientConfirmMac).toString('base64'),
        sessionId: startRes.body.sessionId,
      },
      method: 'POST',
      path: HOST_API_PATHS.pairingFinish,
      schema: PairingFinishResponseSchema,
    });
    return { kind: 'paired' as const, response: finishRes.body };
  } finally {
    await pairingClient.close();
  }
}
