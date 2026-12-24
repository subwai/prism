import { requirePresent } from '#__tests__/test-media';
import { sendControlHttp } from '#control/__tests__/helpers';
import { HOST_CONTROL_PATHS } from '#control/types';
import {
  connectOwner,
  newMirrorCode,
  readMirrorStatusOf,
  startHost,
  startOwnersHost,
  startPrimary,
} from '#mirror/__tests__/real-hosts';
import { makeTestFolder } from '#mirror/__tests__/test-mirror';
import { MEDIA } from '#notes/__tests__/primary-library';
import { identityOf, makeNote } from '#notes/__tests__/test-notes';
import { signOwnersHandoverRecord } from '#operations/__tests__/test-operations';
import {
  EntryNumbersResponseSchema,
  HOST_API_PATHS,
  HOST_MANAGEMENT_PATHS,
  NOTE_API_PATHS,
  type NoteEdit,
  OPERATION_API_PATHS,
  OperationPageResponseSchema,
  SendNotesResponseSchema,
} from '@prism/sync';
import { cp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, vi } from 'vitest';

// Two real hosts, over real connections: that a host can be made a mirror, keeps up with its
// primary, and can take over from it. The rest is tested with a fake primary.

const WAIT = { interval: 20, timeout: 15_000 };

test(
  'makes a host a mirror, which keeps up with its primary and then takes over from it',
  { timeout: 60_000 },
  async () => {
    const primary = await startPrimary();
    const { client: mirrorClient, host: mirrorHost } = await startOwnersHost(primary.owner, {
      controlServer: true,
    });
    const newCodeFromPrimary = () => newMirrorCode(primary.client);
    /** Has the owner's device make the host a mirror with its copy in `location`. */
    const makeMirror = async (location: string) =>
      mirrorClient.requestJson({
        body: {
          code: await newCodeFromPrimary(),
          folderName: 'Photos',
          location,
          primaryKey: primary.host.identity.spkiFingerprint,
          // Nothing answers at the first address.
          primaryOrigins: ['https://127.0.0.1:1', primary.host.origin],
        },
        method: 'POST',
        path: HOST_MANAGEMENT_PATHS.libraryMirror,
      });
    /** The same for someone at the host, who types in the primary's address and the code. */
    const makeMirrorAtHost = (location: string, code: string) => {
      const { port, token } = requirePresent(mirrorHost.controlServer, 'the control server');
      return sendControlHttp({
        body: JSON.stringify({ code, location, primaryOrigin: primary.host.origin }),
        method: 'POST',
        path: HOST_CONTROL_PATHS.libraryMirror,
        port,
        token,
      });
    };
    // A folder with someone's files in it is never taken.
    const taken = await makeTestFolder();
    await mkdir(path.join(taken, 'Photos/Summer'), { recursive: true });
    await expect(makeMirror(taken)).rejects.toMatchObject({ status: 409 });
    const location = await makeTestFolder();
    const copy = path.join(location, 'Photos');
    await newCodeFromPrimary();
    expect(await makeMirrorAtHost(location, 'AAAA-AAAA')).toMatchObject({ status: 502 });
    expect(await makeMirrorAtHost(location, await newCodeFromPrimary())).toMatchObject({
      json: { hostRole: 'mirror' },
      status: 200,
    });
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
    // A Mac that shows the primary's catalog can find the same file on the mirror.
    const [onPrimary, onMirror] = await Promise.all(
      [primary.client, mirrorClient].map(async (client) => {
        const { body } = await client.requestJson({
          body: { paths: ['Trips/sunset.jpg', 'Trips/nowhere.jpg'] },
          method: 'POST',
          path: HOST_API_PATHS.entryNumbers,
          schema: EntryNumbersResponseSchema,
        });
        expect(body.files).toHaveLength(1);
        return body.files[0];
      }),
    );
    expect(onMirror).toMatchObject({ path: 'Trips/sunset.jpg', size: onPrimary?.size });
    expect(Math.abs((onMirror?.modifiedMs ?? 0) - (onPrimary?.modifiedMs ?? 0))).toBeLessThan(2);
    const readStatus = () => readMirrorStatusOf(mirrorClient);
    expect(await readStatus()).toEqual({
      caughtUpAtMs: expect.any(Number),
      firstMissingFiles: [],
      hasCompared: true,
      keptDays: 30,
      lastApplied: { hash: expect.any(String), sequence: 2 },
      missingFiles: 0,
      primaryKey: primary.host.identity.spkiFingerprint,
      problem: null,
    });

    const keepFilesFor = (keptDays: number) =>
      mirrorClient.requestJson({
        body: { keptDays },
        method: 'PUT',
        path: HOST_MANAGEMENT_PATHS.libraryMirrorKeptDays,
      });
    // A mirror always keeps them for some time.
    await expect(keepFilesFor(0)).rejects.toMatchObject({ status: 400 });
    await keepFilesFor(90);
    expect((await readStatus()).keptDays).toBe(90);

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

    // The owner moves the primary to the mirror, by what the mirror says it has. On a
    // busy computer the old log can end an entry later, so its last number is read, not assumed.
    const lastEntry = await vi.waitFor(async () => {
      const { lastApplied, missingFiles } = await readStatus();
      expect(missingFiles).toBe(0);
      const record = signOwnersHandoverRecord({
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
      return lastApplied?.sequence ?? 0;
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
        body: { afterSequence: lastEntry },
        method: 'POST',
        path: OPERATION_API_PATHS.operations,
        schema: OperationPageResponseSchema,
      });
      const [entryText = '{}'] = body.kind === 'entries' ? body.entries : [];
      expect(JSON.parse(entryText)).toMatchObject({
        primaryNumber: 2,
        sequence: lastEntry + 1,
      });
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

test(
  'a mirror keeps its files when its primary’s library moves, and soon compares with it',
  { timeout: 60_000 },
  async () => {
    const primary = await startPrimary();
    const { client: mirrorClient } = await startOwnersHost(primary.owner);
    const location = await makeTestFolder();
    await mirrorClient.requestJson({
      body: {
        code: await newMirrorCode(primary.client),
        folderName: 'Photos',
        location,
        primaryKey: primary.host.identity.spkiFingerprint,
        primaryOrigins: [primary.host.origin],
      },
      method: 'POST',
      path: HOST_MANAGEMENT_PATHS.libraryMirror,
    });
    const readCopied = (name: string) => readFile(path.join(location, 'Photos', name));
    await vi.waitFor(() => readCopied('Trips/beach.jpg'), WAIT);
    const moveLibrary = (folder: string) =>
      primary.client.requestJson({
        body: { path: folder },
        method: 'PUT',
        path: HOST_MANAGEMENT_PATHS.libraryRoot,
      });
    const { libraryId } = primary.host.identity;

    // An empty folder would have the mirror delete its good copy.
    await expect(moveLibrary(await makeTestFolder())).rejects.toMatchObject({ status: 409 });
    expect(primary.host.identity.libraryRootPath).toBe(primary.library);

    // A new disk's copy, with a photo that no log entry will tell of.
    const newDisk = await makeTestFolder();
    await cp(primary.library, newDisk, { preserveTimestamps: true, recursive: true });
    await writeFile(path.join(newDisk, 'Trips/forest.jpg'), MEDIA.photo);
    await moveLibrary(newDisk);

    expect(primary.host.identity).toMatchObject({ libraryId, libraryRootPath: newDisk });
    await vi.waitFor(() => readCopied('Trips/forest.jpg'), WAIT);
    expect((await readCopied('Trips/beach.jpg')).equals(MEDIA.photo)).toBe(true);
    expect((await readMirrorStatusOf(mirrorClient)).problem).toBeNull();
  },
);
