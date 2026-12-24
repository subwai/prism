import { HOST_MANAGEMENT_PATHS, type PrismHost } from '#index';
import {
  newMirrorCode,
  readMirrorStatusOf,
  startOwnersHost,
  startPrimary,
} from '#mirror/__tests__/real-hosts';
import { makeTestFolder } from '#mirror/__tests__/test-mirror';
import { MEDIA } from '#notes/__tests__/primary-library';
import { identityOf, makeNote } from '#notes/__tests__/test-notes';
import { signOwnersHandoverRecord } from '#operations/__tests__/test-operations';
import { LIBRARY_COPY_NOTE } from '@prism/media';
import {
  type Http2SyncClient,
  NOTE_API_PATHS,
  SendNotesResponseSchema,
  type SignedPrimaryRecord,
} from '@prism/sync';
import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, vi } from 'vitest';

// Three real hosts, as pairing and changing roles take real ones: after an owner moves the primary
// to a mirror, both the old primary and the other mirror follow the new one, and the primary can
// move back.

const WAIT = { interval: 20, timeout: 15_000 };

interface OwnersHost {
  client: Http2SyncClient;
  host: PrismHost;
}

/** Waits until `folder` has the note that warns whoever opens a copy of a library, or lost it. */
async function waitForCopyNote(folder: string, isThere: boolean) {
  await vi.waitFor(() => {
    expect(existsSync(path.join(folder, LIBRARY_COPY_NOTE))).toBe(isThere);
  }, WAIT);
}

/** Asks `follower`, over `path`, to pair with `primary` and copy its library. */
async function askToCopy(
  follower: OwnersHost,
  primary: OwnersHost,
  request: { body?: object; path: string },
) {
  await follower.client.requestJson({
    body: {
      ...request.body,
      code: await newMirrorCode(primary.client),
      primaryKey: primary.host.identity.spkiFingerprint,
      primaryOrigins: [primary.host.origin],
    },
    method: 'POST',
    path: request.path,
  });
}

const follow = (follower: OwnersHost, primary: OwnersHost) =>
  askToCopy(follower, primary, { path: HOST_MANAGEMENT_PATHS.libraryMirrorPrimary });

test(
  'the old primary and the other mirrors follow the new primary',
  { timeout: 60_000 },
  async () => {
    const oldPrimary = await startPrimary();
    const { owner } = oldPrimary;
    const newPrimary = await startOwnersHost(owner);
    const otherMirror = await startOwnersHost(owner);
    const copies: string[] = [];
    for (const mirror of [newPrimary, otherMirror]) {
      // oxlint-disable-next-line no-await-in-loop -- the primary has one pairing window at a time
      const location = await makeTestFolder();
      copies.push(path.join(location, 'Photos'));
      // oxlint-disable-next-line no-await-in-loop
      await askToCopy(mirror, oldPrimary, {
        body: { folderName: 'Photos', location },
        path: HOST_MANAGEMENT_PATHS.libraryMirror,
      });
    }
    const [newLibrary = '', otherCopy = ''] = copies;
    // A host that is the primary itself follows none.
    await expect(follow(oldPrimary, oldPrimary)).rejects.toMatchObject({ status: 409 });

    /** Moves the primary once the mirror `to` has every file, and gives the record that did. */
    const movePrimary = async (from: OwnersHost, to: OwnersHost, previous: SignedPrimaryRecord) => {
      const record = await vi.waitFor(async () => {
        const status = await readMirrorStatusOf(to.client);
        expect(status).toMatchObject({ hasCompared: true, missingFiles: 0, problem: null });
        const signed = signOwnersHandoverRecord({
          continuesAfter: status.lastApplied,
          hostKey: to.host.identity.spkiFingerprint,
          owner,
          previous,
        });
        await from.client.requestJson({
          body: { record: signed },
          method: 'POST',
          path: HOST_MANAGEMENT_PATHS.libraryPrimaryMove,
        });
        return signed;
      }, WAIT);
      await vi.waitFor(() => {
        expect(to.host.library?.primary).toBeTruthy();
      }, WAIT);
      await to.host.library?.waitUntilReady();
      return record;
    };
    await waitForCopyNote(newLibrary, true);
    const move = await movePrimary(oldPrimary, newPrimary, oldPrimary.record);
    await waitForCopyNote(newLibrary, false);
    await waitForCopyNote(oldPrimary.library, true);

    // The other mirror sees that it copies a host that is no longer the primary.
    await vi.waitFor(async () => {
      expect(await readMirrorStatusOf(otherMirror.client)).toMatchObject({
        primaryKey: oldPrimary.host.identity.spkiFingerprint,
        problem: { message: expect.stringContaining('no longer the library’s primary') },
      });
    }, WAIT);
    // Someone puts a file into the old primary's folder, where nothing logs it any more.
    await writeFile(path.join(oldPrimary.library, 'stray.jpg'), MEDIA.photo);
    await follow(otherMirror, newPrimary);
    await follow(oldPrimary, newPrimary);
    expect(oldPrimary.host.identity.role).toBe('mirror');

    const beach = 'Trips/beach.jpg';
    const before = await readFile(path.join(newLibrary, beach));
    const rating = {
      file: await identityOf(newLibrary, beach),
      kind: 'rate-file',
      rating: 4,
    } as const;
    await newPrimary.client.requestJson({
      body: { notes: [makeNote(owner, rating)] },
      method: 'POST',
      path: NOTE_API_PATHS.notes,
      schema: SendNotesResponseSchema,
    });
    await vi.waitFor(async () => {
      const [rated, ...followed] = await Promise.all(
        [newLibrary, otherCopy, oldPrimary.library].map((folder) =>
          readFile(path.join(folder, beach)),
        ),
      );
      expect(rated?.equals(before)).toBe(false);
      expect(followed.map((file) => rated?.equals(file))).toEqual([true, true]);
    }, WAIT);
    // The old primary's copy matches the new one's, and what was only there is kept for a while.
    await vi.waitFor(async () => {
      expect(await readdir(oldPrimary.library)).not.toContain('stray.jpg');
    }, WAIT);
    const kept = await readdir(path.join(oldPrimary.library, '.prism-mirror/kept'), {
      recursive: true,
    });
    expect(kept.map((name) => path.basename(name))).toContain('stray.jpg');

    await movePrimary(newPrimary, oldPrimary, move);
    expect(oldPrimary.host.identity.role).toBe('primary');
    expect(newPrimary.host.identity.role).toBe('read-only');
  },
);
