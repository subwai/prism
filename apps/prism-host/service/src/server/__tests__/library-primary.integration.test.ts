import { pairAndConfigureLibrary } from '#__tests__/test-media';
import { startPrismHost } from '#index';
import { MEDIA } from '#notes/__tests__/primary-library';
import { identityOf, makeNote, type TestDevice } from '#notes/__tests__/test-notes';
import { signOwnersFirstRecord } from '#operations/__tests__/test-operations';
import {
  cleanupTempDirs,
  makeTrackedTempDir,
  pairClientOverHttp2,
} from '#server/__tests__/helpers';
import {
  deviceRolePath,
  generateDeviceIdentity,
  GonePathsResponseSchema,
  HOST_API_PATHS,
  HOST_MANAGEMENT_PATHS,
  HostCapabilitiesSchema,
  type HostEvent,
  HostEventSchema,
  HostStatusSchema,
  Http2SyncClient,
  NOTE_API_PATHS,
  NOTE_FORMAT_VERSION,
  OpenPairingWindowResponseSchema,
  OPERATION_API_PATHS,
  type OperationPageResponse,
  OperationPageResponseSchema,
  PrimaryRecordsResponseSchema,
  readOperation,
  SendNotesResponseSchema,
  type SignedPrimaryRecord,
} from '@prism/sync';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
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

/** Asks the host, as the device of `client`, to become the library's primary by `record`. */
function makePrimary(client: Http2SyncClient, record: SignedPrimaryRecord) {
  return client.requestJson({
    body: { record },
    method: 'POST',
    path: HOST_MANAGEMENT_PATHS.libraryPrimary,
  });
}

/** Asks the host for its operation-log entries after `afterSequence`. */
async function pullOperations(
  client: Http2SyncClient,
  afterSequence: number,
): Promise<OperationPageResponse> {
  const { body } = await client.requestJson({
    body: { afterSequence },
    method: 'POST',
    path: OPERATION_API_PATHS.operations,
    schema: OperationPageResponseSchema,
  });
  return body;
}

/** Pulls until the log holds an entry, as a mirror polling its primary would. */
async function pullFirstEntries(client: Http2SyncClient): Promise<string[]> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- polling, one request at a time
    const page = await pullOperations(client, 0);
    if (page.kind === 'entries' && page.entries.length > 0) {
      return page.entries;
    }
    // oxlint-disable-next-line no-await-in-loop
    await sleep(100);
  }
  throw new Error('The operation log stayed empty.');
}

/** Reads `events` until the host has sent its library's status `times` times. */
async function readLibraryStatuses(events: AsyncIterable<HostEvent>, times: number) {
  let left = times;
  for await (const event of events) {
    left -= event.kind === 'library-status' ? 1 : 0;
    if (left === 0) {
      return;
    }
  }
  throw new Error('The host closed the event stream.');
}

describe('making a host the library’s primary', () => {
  it(
    'is an owner’s choice, made once, after which the host takes edits',
    { timeout: 30_000 },
    async () => {
      const dataDir = makeTrackedTempDir(tempDirs, 'prism-primary-data-');
      const libraryRoot = makeTrackedTempDir(tempDirs, 'prism-primary-photos-');
      await mkdir(path.join(libraryRoot, 'Trips'));
      await writeFile(path.join(libraryRoot, 'Trips/beach.jpg'), MEDIA.photo);
      const host = await startPrismHost({ ...HOST_OPTIONS, dataDir });
      const { client: owner, ownerIdentity } = await pairAndConfigureLibrary(
        host,
        libraryRoot,
        'owner-mac',
      );
      const libraryId = host.library?.libraryId ?? '';
      const ownerDevice = { deviceId: 'owner-mac', identity: ownerIdentity };
      const record = signOwnersFirstRecord({
        hostKey: host.identity.spkiFingerprint,
        libraryId,
        owner: ownerDevice,
      });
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
        await expect(makePrimary(member, record)).rejects.toMatchObject({ status: 403 });
        // A read-only host keeps no operation log.
        await expect(pullOperations(owner, 0)).rejects.toMatchObject({ status: 409 });
        // The record must name this host, and be signed by the owner's Mac that sends it.
        const otherHost = signOwnersFirstRecord({
          hostKey: `sha256:${'0'.repeat(64)}`,
          libraryId,
          owner: ownerDevice,
        });
        await expect(makePrimary(owner, otherHost)).rejects.toMatchObject({ status: 400 });
        const signedByMember = signOwnersFirstRecord({
          hostKey: host.identity.spkiFingerprint,
          libraryId,
          owner: { deviceId: 'member-mac', identity: memberIdentity },
        });
        await expect(makePrimary(owner, signedByMember)).rejects.toMatchObject({ status: 400 });

        const events = await member.subscribeEvents({
          path: HOST_API_PATHS.events,
          schema: HostEventSchema,
        });
        await expect(makePrimary(owner, record)).resolves.toMatchObject({
          body: { hostRole: 'primary' },
        });
        // Sent on subscribing, and again for the new role, when a connected Mac asks for the role.
        await readLibraryStatuses(events, 2);
        // A second time, or from another owner's Mac, it is refused: the library has a primary.
        await expect(makePrimary(owner, record)).rejects.toMatchObject({ status: 409 });
        const { body: records } = await member.requestJson({
          method: 'GET',
          path: OPERATION_API_PATHS.primaryRecords,
          schema: PrimaryRecordsResponseSchema,
        });
        expect(records.records).toEqual([record]);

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

        // A rating changes a file, which the log has for mirrors to pull.
        await member.requestJson({
          body: {
            notes: [
              makeNote(device, {
                file: await identityOf(libraryRoot, 'Trips/beach.jpg'),
                kind: 'rate-file',
                rating: 4,
              }),
            ],
          },
          method: 'POST',
          path: NOTE_API_PATHS.notes,
          schema: SendNotesResponseSchema,
        });
        const [entryText = ''] = await pullFirstEntries(owner);
        expect(readOperation(entryText)).toMatchObject({
          entry: {
            change: { kind: 'change-file', path: 'Trips/beach.jpg' },
            primaryNumber: 1,
            sequence: 1,
          },
          kind: 'valid',
        });
        const { body: goneAnswer } = await owner.requestJson({
          body: { paths: ['Trips/beach.jpg', 'Trips/forest.jpg'] },
          method: 'POST',
          path: OPERATION_API_PATHS.gonePaths,
          schema: GonePathsResponseSchema,
        });
        expect(goneAnswer.gone).toEqual(['Trips/forest.jpg']);
        await expect(pullOperations(owner, 1)).resolves.toEqual({
          entries: [],
          kind: 'entries',
          lastSequence: 1,
        });

        // An owner makes the member a viewer: its Mac hears at once to ask, and is told its role.
        expect(capabilities.deviceRole).toBe('member');
        const laterEvents = await member.subscribeEvents({
          path: HOST_API_PATHS.events,
          schema: HostEventSchema,
        });
        await owner.requestJson({
          body: { role: 'viewer' },
          method: 'PUT',
          path: deviceRolePath('member-mac'),
        });
        await readLibraryStatuses(laterEvents, 2);
        const { body: status } = await member.requestJson({
          method: 'GET',
          path: HOST_API_PATHS.status,
          schema: HostStatusSchema,
        });
        expect(status.capabilities).toMatchObject({ deviceRole: 'viewer', hostRole: 'primary' });
      } finally {
        await member.close();
        await owner.close();
        await host.close();
      }
    },
  );
});
