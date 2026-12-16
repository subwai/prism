import { pairAndConfigureLibrary } from '#__tests__/test-media';
import { HOST_MANAGEMENT_PATHS, OpenPairingWindowResponseSchema, startPrismHost } from '#index';
import { makeNote, type TestDevice } from '#notes/__tests__/test-notes';
import {
  cleanupTempDirs,
  makeTrackedTempDir,
  pairClientOverHttp2,
} from '#server/__tests__/helpers';
import {
  generateDeviceIdentity,
  HOST_API_PATHS,
  HostCapabilitiesSchema,
  Http2SyncClient,
  NOTE_API_PATHS,
  NOTE_FORMAT_VERSION,
  SendNotesResponseSchema,
} from '@prism/sync';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

const HOST_OPTIONS = {
  announce: false,
  heartbeatIntervalMs: 0,
  host: '127.0.0.1',
  inProcessCatalog: true,
  port: 0,
  snapshotIntervalMs: 0,
} as const;

/** Asks the host, as the device of `client`, to become the library's primary. */
function makePrimary(client: Http2SyncClient) {
  return client.requestJson({ method: 'POST', path: HOST_MANAGEMENT_PATHS.libraryPrimary });
}

describe('making a host the library’s primary', () => {
  it(
    'is an owner’s choice, made once, after which the host takes edits',
    { timeout: 30_000 },
    async () => {
      const dataDir = makeTrackedTempDir(tempDirs, 'prism-primary-data-');
      const libraryRoot = makeTrackedTempDir(tempDirs, 'prism-primary-photos-');
      await mkdir(path.join(libraryRoot, 'Trips'));
      const host = await startPrismHost({ ...HOST_OPTIONS, dataDir });
      const { client: owner } = await pairAndConfigureLibrary(host, libraryRoot, 'owner-mac');
      const memberIdentity = generateDeviceIdentity({ commonName: 'Member Mac' });
      const window = await owner.requestJson({
        body: { role: 'member' },
        method: 'POST',
        path: HOST_MANAGEMENT_PATHS.pairingWindow,
        schema: OpenPairingWindowResponseSchema,
      });
      await pairClientOverHttp2({
        clientIdentity: memberIdentity,
        code: window.body.code,
        deviceId: 'member-mac',
        deviceName: 'Member Mac',
        origin: host.origin,
      });
      const member = await Http2SyncClient.connect({
        clientIdentity: memberIdentity,
        mode: { expectedHostFingerprint: host.identity.spkiFingerprint, kind: 'pinned' },
        origin: host.origin,
      });
      try {
        await expect(makePrimary(member)).rejects.toMatchObject({ status: 403 });

        await expect(makePrimary(owner)).resolves.toMatchObject({ body: { hostRole: 'primary' } });
        // A second time, or from another owner's Mac, it is refused: the library has a primary.
        await expect(makePrimary(owner)).rejects.toMatchObject({ status: 409 });

        const { body: capabilities } = await member.requestJson({
          method: 'GET',
          path: HOST_API_PATHS.capabilities,
          schema: HostCapabilitiesSchema,
        });
        expect(capabilities).toMatchObject({
          hostRole: 'primary',
          noteFormats: [NOTE_FORMAT_VERSION],
        });
        // Its library runtime opened again as a primary's, so it takes a member's notes now.
        const device: TestDevice = {
          deviceId: 'member-mac',
          identity: memberIdentity,
          nextSequence: 1,
        };
        const sent = await member.requestJson({
          body: {
            notes: [
              makeNote(device, {
                folder: { fileIdHint: null, path: 'Trips' },
                kind: 'rate-folder',
                rating: 3,
              }),
            ],
          },
          method: 'POST',
          path: NOTE_API_PATHS.notes,
          schema: SendNotesResponseSchema,
        });
        expect(sent.body.receipts).toMatchObject([{ kind: 'kept', sequence: 1 }]);
      } finally {
        await member.close();
        await owner.close();
        await host.close();
      }
    },
  );
});
