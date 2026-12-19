import { formatHostOrigin } from '#hosts/connection-pool';
import type { HostStore } from '#hosts/store';
import {
  errorMessage,
  type PairHostInput,
  type PairHostResult,
  type SavedHost,
} from '@prism/shared';
import {
  CHANGE_FORMAT_VERSION,
  checkVersionCompatibility,
  type ClientCapabilities,
  fingerprintsEqual,
  fingerprintSpkiDer,
  finishClientPake,
  HOST_API_PATHS,
  HOST_API_VERSION,
  Http2SyncClient,
  type PairingFinishRequest,
  type PairingFinishResponse,
  PairingFinishResponseSchema,
  type PairingStartRequest,
  PairingStartResponseSchema,
  SNAPSHOT_FORMAT_VERSION,
  startClientPake,
} from '@prism/sync';

const DEFAULT_PAIRING_TIMEOUT_MS = 10_000;

/** Options for pairing with a Prism Host over PAKE. */
export interface PairWithHostOptions {
  /** Prism desktop version reported during version negotiation. */
  prismVersion: string;
  signal?: AbortSignal;
  store: HostStore;
  timeoutMs?: number;
}

function buildClientCapabilities(prismVersion: string): ClientCapabilities {
  return {
    apiVersions: [HOST_API_VERSION],
    changeFormats: [CHANGE_FORMAT_VERSION],
    noteFormats: [],
    prismVersion,
    snapshotFormats: [SNAPSHOT_FORMAT_VERSION],
  };
}

function decodeBase64Bytes(base64: string, label: string): Uint8Array {
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length === 0) {
    throw new Error(`Host returned an empty ${label}.`);
  }
  return new Uint8Array(bytes);
}

function buildPairedSavedHost(params: {
  existing: SavedHost | undefined;
  finishResponse: PairingFinishResponse;
  input: PairHostInput;
  nowMs: number;
  observedHostFingerprint: string;
}): SavedHost {
  const { existing, finishResponse, input, nowMs, observedHostFingerprint } = params;
  const lanMacAddress = finishResponse.lanMacAddress ?? existing?.lanMacAddress;
  return {
    addresses: {
      custom:
        input.customAddress === undefined
          ? (existing?.addresses.custom ?? null)
          : input.customAddress,
      local: input.address.trim(),
      public: existing?.addresses.public ?? null,
    },
    displayName: finishResponse.hostName,
    fingerprint: observedHostFingerprint,
    hostId: finishResponse.hostId,
    hostRole: finishResponse.capabilities.hostRole,
    ...(lanMacAddress === undefined ? {} : { lanMacAddress }),
    lastConnectedMs: nowMs,
    libraryId: finishResponse.capabilities.libraryId,
    libraryName: existing?.libraryName ?? null,
    pairedAtMs: nowMs,
    port: input.port,
    role: finishResponse.role,
  };
}

/**
 * Executes the 2-step CPace PAKE pairing exchange with a Prism Host over HTTP/2 and pins the
 * host's SPKI fingerprint only after verifying the host's key-confirmation MAC and protocol
 * compatibility.
 */
export async function pairWithHost(
  input: PairHostInput,
  options: PairWithHostOptions,
): Promise<PairHostResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PAIRING_TIMEOUT_MS;
  const origin = formatHostOrigin(input.address, input.port);
  let client: Http2SyncClient | null = null;

  try {
    const identity = await options.store.getOrCreateIdentity();
    client = await Http2SyncClient.connect({
      clientIdentity: {
        certificatePem: identity.certificatePem,
        privateKeyPem: identity.privateKeyPem,
      },
      connectTimeoutMs: timeoutMs,
      mode: { kind: 'pairing' },
      origin,
      signal: options.signal,
    });

    // Bind PAKE directly to the peer TLS key observed on this socket so an impostor host on
    // mDNS cannot relay the one-time pairing code to the real host.
    const observedHostFingerprint = client.peerFingerprint;
    const pakeStart = startClientPake({
      clientFingerprint: identity.fingerprint,
      code: input.code,
      hostFingerprint: observedHostFingerprint,
    });

    const deviceName = input.deviceName?.trim() || identity.deviceName;
    const startBody: PairingStartRequest = {
      clientPakeMessageBase64: Buffer.from(pakeStart.message).toString('base64'),
      clientPublicKeyDerBase64: identity.publicKeyDerBase64,
      deviceId: identity.deviceId,
      deviceName,
    };

    const { body: startResponse } = await client.requestJson({
      body: startBody,
      method: 'POST',
      path: HOST_API_PATHS.pairingStart,
      schema: PairingStartResponseSchema,
      signal: options.signal,
      timeoutMs,
    });

    if (!fingerprintsEqual(startResponse.hostFingerprint, observedHostFingerprint)) {
      return {
        error: 'Host reported a different public-key fingerprint than its TLS certificate.',
        kind: 'failed',
      };
    }

    const hostPakeMessage = decodeBase64Bytes(
      startResponse.hostPakeMessageBase64,
      'host PAKE message',
    );
    const hostConfirmMac = decodeBase64Bytes(
      startResponse.hostConfirmMacBase64,
      'host confirmation MAC',
    );

    const verification = finishClientPake({
      hostConfirmMac,
      hostMessage: hostPakeMessage,
      state: pakeStart.state,
    });
    if (verification.kind !== 'verified') {
      return { error: verification.reason, kind: 'failed' };
    }

    const finishBody: PairingFinishRequest = {
      clientConfirmMacBase64: Buffer.from(verification.clientConfirmMac).toString('base64'),
      sessionId: startResponse.sessionId,
    };

    const { body: finishResponse } = await client.requestJson({
      body: finishBody,
      method: 'POST',
      path: HOST_API_PATHS.pairingFinish,
      schema: PairingFinishResponseSchema,
      signal: options.signal,
      timeoutMs,
    });

    if (finishResponse.hostId !== startResponse.hostId) {
      return {
        error: 'Host returned a mismatched host identifier during pairing confirmation.',
        kind: 'failed',
      };
    }

    if (!fingerprintsEqual(finishResponse.hostFingerprint, observedHostFingerprint)) {
      return {
        error: 'Host fingerprint changed during pairing confirmation.',
        kind: 'failed',
      };
    }

    const hostSpkiDer = decodeBase64Bytes(finishResponse.hostPublicKeyDerBase64, 'host public key');
    if (!fingerprintsEqual(fingerprintSpkiDer(hostSpkiDer), observedHostFingerprint)) {
      return {
        error: 'Host public key bytes do not match its TLS certificate.',
        kind: 'failed',
      };
    }

    const compatibility = checkVersionCompatibility(
      buildClientCapabilities(options.prismVersion),
      finishResponse.capabilities,
    );
    if (compatibility.kind !== 'compatible') {
      return { error: compatibility.reason, kind: 'failed' };
    }

    const existing = await options.store.getSavedHost(finishResponse.hostId);
    const savedHost = buildPairedSavedHost({
      existing,
      finishResponse,
      input,
      nowMs: Date.now(),
      observedHostFingerprint,
    });

    const stored = await options.store.upsertSavedHost(savedHost);
    return { host: stored, kind: 'paired' };
  } catch (error) {
    return { error: errorMessage(error), kind: 'failed' };
  } finally {
    if (client) {
      await client.close().catch(() => null);
    }
  }
}
