import { finishClientPake, startClientPake } from '#auth/pake';
import { fingerprintsEqual, fingerprintSpkiDer } from '#auth/pinning';
import type { DeviceIdentity } from '#auth/x509';
import {
  type PairingFinishRequest,
  type PairingFinishResponse,
  PairingFinishResponseSchema,
  type PairingStartRequest,
  PairingStartResponseSchema,
} from '#protocol/host';
import { HOST_API_PATHS } from '#protocol/primitives';
import {
  CHANGE_FORMAT_VERSION,
  checkVersionCompatibility,
  HOST_API_VERSION,
  SNAPSHOT_FORMAT_VERSION,
} from '#protocol/versions';
import { Http2SyncClient } from '#transport/http2-client';

const DEFAULT_TIMEOUT_MS = 10_000;

export interface PairWithHostOptions {
  /** The one-time code from the host's pairing window. */
  code: string;
  deviceId: string;
  deviceName: string;
  /** The keys this device will always connect to the host with. */
  identity: DeviceIdentity;
  /** `https://host:port`. */
  origin: string;
  prismVersion: string;
  signal?: AbortSignal;
  /** How long connecting, and each request, may take. */
  timeoutMs?: number;
}

/** A host this device is now paired with. */
export interface PairedWithHost {
  host: PairingFinishResponse;
  /** The host's public key, to check on every connection from now on. */
  hostFingerprint: string;
}

/**
 * Pairs this device with a host, by proving to each other that both know the code, without
 * sending it (see `auth/pake.ts`). Throws if the code is wrong, the host isn't who it says, or
 * the two builds can't work together.
 */
export async function pairWithHost(options: PairWithHostOptions): Promise<PairedWithHost> {
  const { code, deviceId, deviceName, identity, origin, signal } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const client = await Http2SyncClient.connect({
    clientIdentity: identity,
    connectTimeoutMs: timeoutMs,
    mode: { kind: 'pairing' },
    origin,
    signal,
  });
  try {
    // The code is bound to the key seen on this very connection, so an impostor on the network
    // can't pass it on to the real host.
    const hostFingerprint = client.peerFingerprint;
    const pake = startClientPake({
      clientFingerprint: identity.fingerprint,
      code,
      hostFingerprint,
    });
    const start: PairingStartRequest = {
      clientPakeMessageBase64: Buffer.from(pake.message).toString('base64'),
      clientPublicKeyDerBase64: Buffer.from(identity.publicKeyDer).toString('base64'),
      deviceId,
      deviceName,
    };
    const { body: started } = await client.requestJson({
      body: start,
      method: 'POST',
      path: HOST_API_PATHS.pairingStart,
      schema: PairingStartResponseSchema,
      signal,
      timeoutMs,
    });
    if (!fingerprintsEqual(started.hostFingerprint, hostFingerprint)) {
      throw new Error('Host reported a different public-key fingerprint than its TLS certificate.');
    }

    const verification = finishClientPake({
      hostConfirmMac: Buffer.from(started.hostConfirmMacBase64, 'base64'),
      hostMessage: Buffer.from(started.hostPakeMessageBase64, 'base64'),
      state: pake.state,
    });
    if (verification.kind !== 'verified') {
      throw new Error(verification.reason);
    }
    const finish: PairingFinishRequest = {
      clientConfirmMacBase64: Buffer.from(verification.clientConfirmMac).toString('base64'),
      sessionId: started.sessionId,
    };
    const { body: host } = await client.requestJson({
      body: finish,
      method: 'POST',
      path: HOST_API_PATHS.pairingFinish,
      schema: PairingFinishResponseSchema,
      signal,
      timeoutMs,
    });
    checkSameHost({ host, hostFingerprint, startedHostId: started.hostId });

    const compatibility = checkVersionCompatibility(
      {
        apiVersions: [HOST_API_VERSION],
        changeFormats: [CHANGE_FORMAT_VERSION],
        noteFormats: [],
        prismVersion: options.prismVersion,
        snapshotFormats: [SNAPSHOT_FORMAT_VERSION],
      },
      host.capabilities,
    );
    if (compatibility.kind !== 'compatible') {
      throw new Error(compatibility.reason);
    }
    return { host, hostFingerprint };
  } finally {
    await client.close().catch(() => null);
  }
}

/** Throws unless the host that finished pairing is the one that started it. */
function checkSameHost(options: {
  host: PairingFinishResponse;
  hostFingerprint: string;
  startedHostId: string;
}): void {
  const { host, hostFingerprint, startedHostId } = options;
  if (host.hostId !== startedHostId) {
    throw new Error('Host returned a mismatched host identifier during pairing confirmation.');
  }
  if (!fingerprintsEqual(host.hostFingerprint, hostFingerprint)) {
    throw new Error('Host fingerprint changed during pairing confirmation.');
  }
  const publicKey = Buffer.from(host.hostPublicKeyDerBase64, 'base64');
  if (!fingerprintsEqual(fingerprintSpkiDer(publicKey), hostFingerprint)) {
    throw new Error('Host public key bytes do not match its TLS certificate.');
  }
}
