import { pairAndConfigureLibrary } from '#__tests__/test-media';
import {
  HOST_MANAGEMENT_PATHS,
  MirrorStatusSchema,
  OpenPairingWindowResponseSchema,
  type PrismHost,
  startPrismHost,
} from '#index';
import { makeTestFolder } from '#mirror/__tests__/test-mirror';
import { MEDIA } from '#notes/__tests__/primary-library';
import { identityOf, makeNote, type TestDevice } from '#notes/__tests__/test-notes';
import { signFirstPrimaryRecord, signHandoverRecord } from '#operations/__tests__/test-operations';
import { pairClientOverHttp2 } from '#server/__tests__/helpers';
import {
  Http2SyncClient,
  NOTE_API_PATHS,
  type NoteEdit,
  OPERATION_API_PATHS,
  OperationPageResponseSchema,
  SendNotesResponseSchema,
} from '@prism/sync';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

// The one test of two real hosts, over real connections: that a host can be made a mirror, keeps up
// with its primary, and can take over from it. The rest is tested with a fake primary.

const WAIT = { interval: 20, timeout: 15_000 };

async function startHost(dataDir: string) {
  const host = await startPrismHost({
    announce: false,
    dataDir,
    heartbeatIntervalMs: 0,
    host: '127.0.0.1',
    inProcessCatalog: true,
    mirrorCheckIntervalMs: 50,
    port: 0,
    snapshotIntervalMs: 0,
  });
  onTestFinished(() => host.close());
  return host;
}

/** A primary host of a new library that holds one photo, and its owner's connection to it. */
async function startPrimary() {
  const library = await makeTestFolder();
  await mkdir(path.join(library, 'Trips'));
  await writeFile(path.join(library, 'Trips/beach.jpg'), MEDIA.photo);
  const dataDir = await makeTestFolder();
  const host = await startHost(dataDir);
  const { client, ownerIdentity } = await pairAndConfigureLibrary(host, library, 'owner-mac');
  onTestFinished(() => client.close());
  const owner: TestDevice = { deviceId: 'owner-mac', identity: ownerIdentity, nextSequence: 1 };
  const record = signFirstPrimaryRecord({
    hostKey: host.identity.spkiFingerprint,
    libraryId: host.library?.libraryId ?? '',
    owner,
  });
  await client.requestJson({
    body: { record },
    method: 'POST',
    path: HOST_MANAGEMENT_PATHS.libraryPrimary,
  });
  await host.library?.waitUntilReady();
  return { client, dataDir, host, library, owner, record };
}

/** The connection of an owner already paired with `host`. */
async function connectOwner(host: PrismHost, { identity }: TestDevice) {
  const client = await Http2SyncClient.connect({
    clientIdentity: identity,
    mode: { expectedHostFingerprint: host.identity.spkiFingerprint, kind: 'pinned' },
    origin: host.origin,
  });
  onTestFinished(() => client.close());
  return client;
}

test(
  'makes a host a mirror, which keeps up with its primary and then takes over from it',
  { timeout: 60_000 },
  async () => {
    const primary = await startPrimary();
    const mirrorHost = await startHost(await makeTestFolder());
    const { identity } = primary.owner;
    await pairClientOverHttp2({
      clientIdentity: identity,
      code: mirrorHost.initialSetupCode ?? '',
      deviceId: 'owner-mac',
      deviceName: 'Owner Mac',
      origin: mirrorHost.origin,
    });
    const mirrorClient = await connectOwner(mirrorHost, primary.owner);

    /** Makes the host a mirror with its copy in `location`, with a new code from the primary. */
    const makeMirror = async (location: string) => {
      const { body: window } = await primary.client.requestJson({
        body: { role: 'viewer' },
        method: 'POST',
        path: HOST_MANAGEMENT_PATHS.pairingWindow,
        schema: OpenPairingWindowResponseSchema,
      });
      return mirrorClient.requestJson({
        body: {
          code: window.code,
          folderName: 'Photos',
          location,
          primaryKey: primary.host.identity.spkiFingerprint,
          // Nothing answers at the first address.
          primaryOrigins: ['https://127.0.0.1:1', primary.host.origin],
        },
        method: 'POST',
        path: HOST_MANAGEMENT_PATHS.libraryMirror,
      });
    };
    // A folder with someone's files in it is never taken.
    const taken = await makeTestFolder();
    await mkdir(path.join(taken, 'Photos/Summer'), { recursive: true });
    await expect(makeMirror(taken)).rejects.toMatchObject({ status: 409 });
    const location = await makeTestFolder();
    const copy = path.join(location, 'Photos');
    await expect(makeMirror(location)).resolves.toMatchObject({ body: { hostRole: 'mirror' } });
    await expect(makeMirror(await makeTestFolder())).rejects.toMatchObject({ status: 409 });
    await expect(
      mirrorClient.requestJson({
        body: { path: await makeTestFolder() },
        method: 'PUT',
        path: HOST_MANAGEMENT_PATHS.libraryRoot,
      }),
    ).rejects.toMatchObject({ status: 409 });

    const edit = (change: NoteEdit, client = primary.client) =>
      client.requestJson({
        body: { notes: [makeNote(primary.owner, change)] },
        method: 'POST',
        path: NOTE_API_PATHS.notes,
        schema: SendNotesResponseSchema,
      });
    const expectSameFile = (name: string) =>
      vi.waitFor(async () => {
        const [copied, original] = await Promise.all(
          [copy, primary.library].map((folder) => readFile(path.join(folder, name))),
        );
        expect(copied?.equals(original ?? Buffer.alloc(0))).toBe(true);
      }, WAIT);
    const beach = 'Trips/beach.jpg';

    // The photo was there before the log began.
    await expectSameFile(beach);
    await edit({ file: await identityOf(primary.library, beach), kind: 'rate-file', rating: 5 });
    await vi.waitFor(async () => {
      expect((await readFile(path.join(copy, beach))).equals(MEDIA.photo)).toBe(false);
    }, WAIT);
    await expectSameFile(beach);

    const { ino } = await stat(path.join(copy, beach));
    await edit({
      file: await identityOf(primary.library, beach),
      kind: 'rename-file',
      newName: 'sunset.jpg',
    });
    await expectSameFile('Trips/sunset.jpg');
    // The same file, moved rather than copied again.
    expect((await stat(path.join(copy, 'Trips/sunset.jpg'))).ino).toBe(ino);

    // The mirror's own catalog lists its copy, so its clients can browse it.
    await vi.waitFor(async () => {
      const entry = await mirrorHost.library?.library.catalog.call(
        'entryNumber',
        'Trips/sunset.jpg',
      );
      expect(entry).toEqual(expect.any(Number));
    }, WAIT);
    const readStatus = async () => {
      const { body } = await mirrorClient.requestJson({
        method: 'GET',
        path: HOST_MANAGEMENT_PATHS.libraryMirror,
        schema: MirrorStatusSchema,
      });
      return body;
    };
    expect(await readStatus()).toEqual({
      hasCompared: true,
      lastApplied: { hash: expect.any(String), sequence: 2 },
      missingFiles: 0,
      problem: null,
    });

    // The primary comes back at another address.
    await primary.client.close();
    await primary.host.close();
    await vi.waitFor(async () => {
      expect((await readStatus()).problem).toMatchObject({ isPrimaryUnreachable: true });
    }, WAIT);
    const movedPrimary = await startHost(primary.dataDir);
    const giveAddress = (origin: string) =>
      mirrorClient.requestJson({
        body: { primaryOrigins: [origin] },
        method: 'PUT',
        path: HOST_MANAGEMENT_PATHS.libraryMirrorPrimaryAddress,
      });
    // Another host answers here, but not with the primary's key.
    await expect(giveAddress(mirrorHost.origin)).rejects.toMatchObject({ status: 502 });
    await giveAddress(movedPrimary.origin);
    const change: NoteEdit = {
      file: await identityOf(primary.library, 'Trips/sunset.jpg'),
      kind: 'rename-file',
      newName: 'dusk.jpg',
    };
    const primaryClient = await connectOwner(movedPrimary, primary.owner);
    await edit(change, primaryClient);
    await expectSameFile('Trips/dusk.jpg');

    // The owner moves the primary to the mirror, by what the mirror says it has.
    await vi.waitFor(async () => {
      const { lastApplied, missingFiles } = await readStatus();
      expect(missingFiles).toBe(0);
      const record = signHandoverRecord({
        continuesAfter: lastApplied,
        hostKey: mirrorHost.identity.spkiFingerprint,
        owner: primary.owner,
        previous: primary.record,
      });
      await expect(
        primaryClient.requestJson({
          body: { record },
          method: 'POST',
          path: HOST_MANAGEMENT_PATHS.libraryPrimaryMove,
        }),
      ).resolves.toMatchObject({ body: { hostRole: 'read-only' } });
    }, WAIT);
    await vi.waitFor(() => {
      expect(mirrorHost.library?.primary).toBeTruthy();
    }, WAIT);

    // The new primary writes the owner's edits, and logs them after the old one's.
    const owner = { ...primary.owner, nextSequence: 1 };
    const rating: NoteEdit = {
      file: await identityOf(copy, 'Trips/dusk.jpg'),
      kind: 'rate-file',
      rating: 2,
    };
    const before = await readFile(path.join(copy, 'Trips/dusk.jpg'));
    await mirrorClient.requestJson({
      body: { notes: [makeNote(owner, rating)] },
      method: 'POST',
      path: NOTE_API_PATHS.notes,
      schema: SendNotesResponseSchema,
    });
    await vi.waitFor(async () => {
      const { body } = await mirrorClient.requestJson({
        body: { afterSequence: 3 },
        method: 'POST',
        path: OPERATION_API_PATHS.operations,
        schema: OperationPageResponseSchema,
      });
      const [entryText = '{}'] = body.kind === 'entries' ? body.entries : [];
      expect(JSON.parse(entryText)).toMatchObject({ primaryNumber: 2, sequence: 4 });
    }, WAIT);
    expect((await readFile(path.join(copy, 'Trips/dusk.jpg'))).equals(before)).toBe(false);

    // The old one never writes again, even after a restart.
    await expect(edit(change, primaryClient)).rejects.toMatchObject({ status: 409 });
    await primaryClient.close();
    await movedPrimary.close();
    const restarted = await startHost(primary.dataDir);
    expect(restarted.identity.role).toBe('read-only');
    const restartedClient = await connectOwner(restarted, primary.owner);
    await expect(edit(change, restartedClient)).rejects.toMatchObject({ status: 409 });
    await expect(
      restartedClient.requestJson({
        body: { record: primary.record },
        method: 'POST',
        path: HOST_MANAGEMENT_PATHS.libraryPrimary,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await readFile(path.join(primary.library, 'Trips/dusk.jpg'))).equals(before)).toBe(
      true,
    );
  },
);
