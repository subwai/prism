import {
  newMirrorCode,
  readMirrorStatusOf,
  startOwnersHost,
  startPrimary,
} from '#mirror/__tests__/real-hosts';
import { makeTestFolder } from '#mirror/__tests__/test-mirror';
import { MEDIA } from '#notes/__tests__/primary-library';
import { HOST_MANAGEMENT_PATHS } from '@prism/sync';
import { cp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, vi } from 'vitest';

// Two real hosts, over real connections, as moving a library opens it again on a real one.

const WAIT = { interval: 20, timeout: 15_000 };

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
    // A check that came while the primary opened its library again failed, and shows until the next
    // one, which copied the file, ends.
    await vi.waitFor(async () => {
      expect((await readMirrorStatusOf(mirrorClient)).problem).toBeNull();
    }, WAIT);
  },
);
