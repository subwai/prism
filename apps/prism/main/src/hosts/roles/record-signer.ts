import type { HostStore } from '#hosts/store';
import type { RecordSigner } from '@prism/sync';

/** This Mac, as the owner's device that signs which host is a library's primary. */
export async function getRecordSigner(store: HostStore): Promise<RecordSigner> {
  const { deviceId, privateKeyPem, publicKeyDerBase64 } = await store.getOrCreateIdentity();
  return {
    deviceId,
    identity: { privateKeyPem, publicKeyDer: Buffer.from(publicKeyDerBase64, 'base64') },
  };
}
