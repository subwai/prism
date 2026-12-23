import { pairAndConfigureLibrary } from '#__tests__/test-media';
import { HOST_MANAGEMENT_PATHS, startPrismHost } from '#index';
import { makeTestFolder, makeTestMirror, readKeptFiles } from '#mirror/__tests__/test-mirror';
import { MirrorPuller } from '#mirror/mirror-puller';
import { MEDIA } from '#notes/__tests__/primary-library';
import { identityOf, makeNote, type TestDevice } from '#notes/__tests__/test-notes';
import { signFirstPrimaryRecord } from '#operations/__tests__/test-operations';
import { findMirrorProgress } from '#repositories/mirror-progress';
import {
  Http2SyncClient,
  NOTE_API_PATHS,
  type NoteEdit,
  SendNotesResponseSchema,
} from '@prism/sync';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, vi } from 'vitest';

// The one test of a mirror against a real primary: that the two agree on the requests, the log's
// entries and the bytes sent over a real connection. The rest is tested with a fake primary.

test('follows a real primary’s edits over a real connection', { timeout: 30_000 }, async () => {
  const library = await makeTestFolder();
  await mkdir(path.join(library, 'Trips'));
  await writeFile(path.join(library, 'Trips/beach.jpg'), MEDIA.photo);
  const host = await startPrismHost({
    announce: false,
    dataDir: await makeTestFolder(),
    heartbeatIntervalMs: 0,
    host: '127.0.0.1',
    inProcessCatalog: true,
    port: 0,
    snapshotIntervalMs: 0,
  });
  const { client, ownerIdentity } = await pairAndConfigureLibrary(host, library, 'owner-mac');
  const owner: TestDevice = { deviceId: 'owner-mac', identity: ownerIdentity, nextSequence: 1 };
  const libraryId = host.library?.libraryId ?? '';
  const hostKey = host.identity.spkiFingerprint;
  await client.requestJson({
    body: { record: signFirstPrimaryRecord({ hostKey, libraryId, owner }) },
    method: 'POST',
    path: HOST_MANAGEMENT_PATHS.libraryPrimary,
  });
  await host.library?.waitUntilReady();

  const mirror = await makeTestMirror({ identity: { libraryId, mirrorHostId: 'mirror-1' } });
  const puller = new MirrorPuller({
    checkIntervalMs: 50,
    connectPrimary: () =>
      Http2SyncClient.connect({
        clientIdentity: ownerIdentity,
        mode: { expectedHostFingerprint: hostKey, kind: 'pinned' },
        origin: host.origin,
      }),
    listOwners: () => [{ deviceId: 'owner-mac', publicKeyFingerprint: ownerIdentity.fingerprint }],
    mirror,
  });

  /** Makes one edit on the primary, and waits until the mirror has applied `sequence`. */
  async function editAndFollow(edit: NoteEdit, sequence: number): Promise<void> {
    await client.requestJson({
      body: { notes: [makeNote(owner, edit)] },
      method: 'POST',
      path: NOTE_API_PATHS.notes,
      schema: SendNotesResponseSchema,
    });
    await vi.waitFor(
      () => {
        expect(puller.problem).toBeNull();
        expect(findMirrorProgress(mirror.db).lastApplied?.sequence).toBe(sequence);
      },
      { interval: 20, timeout: 10_000 },
    );
  }
  const expectSameFile = (name: string) =>
    vi.waitFor(
      async () => {
        const [copy, original] = await Promise.all(
          [mirror.folder, library].map((folder) => readFile(path.join(folder, name))),
        );
        expect(copy?.equals(original ?? Buffer.alloc(0))).toBe(true);
      },
      { interval: 20, timeout: 10_000 },
    );

  try {
    // The log began after the photo was there, so the mirror first hears of it when it's rated,
    // and copies it whole.
    const rate = async (rating: 2 | 5): Promise<NoteEdit> => ({
      file: await identityOf(library, 'Trips/beach.jpg'),
      kind: 'rate-file',
      rating,
    });
    await editAndFollow(await rate(5), 1);
    await expectSameFile('Trips/beach.jpg');
    // The second rating is a patch, written into the copy.
    await editAndFollow(await rate(2), 2);
    await expectSameFile('Trips/beach.jpg');
    expect(Object.keys(await readKeptFiles(mirror))).toEqual(['Trips/beach.jpg.replaced-bytes']);

    await editAndFollow(
      {
        file: await identityOf(library, 'Trips/beach.jpg'),
        kind: 'rename-file',
        newName: 'sunset.jpg',
      },
      3,
    );
    await expectSameFile('Trips/sunset.jpg');
  } finally {
    await puller.close();
    await client.close();
    await host.close();
  }
});
