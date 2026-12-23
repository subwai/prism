import { formatHostOrigin } from '#hosts/connection-pool';
import type { HostStore } from '#hosts/store';
import {
  errorMessage,
  type PairHostInput,
  type PairHostResult,
  type SavedHost,
} from '@prism/shared';
import { type PairingFinishResponse, pairWithHost } from '@prism/sync';

/** Options for pairing with a Prism Host over PAKE. */
export interface PairAndSaveHostOptions {
  /** Prism desktop version reported during version negotiation. */
  prismVersion: string;
  signal?: AbortSignal;
  store: HostStore;
  timeoutMs?: number;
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

/** Pairs this computer with a Prism Host by its one-time code, and saves the host. */
export async function pairAndSaveHost(
  input: PairHostInput,
  options: PairAndSaveHostOptions,
): Promise<PairHostResult> {
  const { prismVersion, signal, store, timeoutMs } = options;
  try {
    const identity = await store.getOrCreateIdentity();
    const { host, hostFingerprint } = await pairWithHost({
      code: input.code,
      deviceId: identity.deviceId,
      deviceName: input.deviceName?.trim() || identity.deviceName,
      identity: {
        certificatePem: identity.certificatePem,
        fingerprint: identity.fingerprint,
        privateKeyPem: identity.privateKeyPem,
        publicKeyDer: Buffer.from(identity.publicKeyDerBase64, 'base64'),
      },
      origin: formatHostOrigin(input.address, input.port),
      prismVersion,
      signal,
      timeoutMs,
    });
    const savedHost = buildPairedSavedHost({
      existing: await store.getSavedHost(host.hostId),
      finishResponse: host,
      input,
      nowMs: Date.now(),
      observedHostFingerprint: hostFingerprint,
    });
    return { host: await store.upsertSavedHost(savedHost), kind: 'paired' };
  } catch (error) {
    return { error: errorMessage(error), kind: 'failed' };
  }
}
