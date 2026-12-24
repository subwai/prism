import { openHostDatabase } from '#database/open';
import { labelLibraryFolder } from '#library/label-library-folder';
import { makeTestFolder } from '#mirror/__tests__/test-mirror';
import { pairDevice } from '#notes/__tests__/test-notes';
import { keepTestPrimaryRecord } from '#operations/__tests__/test-operations';
import { Share, type ShareState } from '@prism/library';
import { LIBRARY_COPY_NOTE } from '@prism/media';
import type { HostRole } from '@prism/shared';
import { readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';

const HOST_KEY = `sha256:${'a'.repeat(64)}`;
const OTHER_HOST_KEY = `sha256:${'b'.repeat(64)}`;

/** A host of `role` whose library's folder is there or not, as `checkFolder` then finds. */
async function openTestLibrary(role: HostRole, options: { primaryKey?: string } = {}) {
  const db = openHostDatabase(':memory:');
  if (options.primaryKey) {
    const owner = pairDevice(db, 'owner-mac', 'owner');
    keepTestPrimaryRecord(db, { hostKey: options.primaryKey, owner });
  }
  const root = await makeTestFolder();
  let state: ShareState = 'online';
  const share = new Share(() => Promise.resolve({ folderAtRoot: '1:1', state }));
  return {
    checkFolder: (found: ShareState) => {
      state = found;
      return share.check();
    },
    label: () =>
      labelLibraryFolder({
        db,
        host: { role, spkiFingerprint: HOST_KEY },
        library: { root, share },
      }),
    root,
  };
}

test.each([
  { host: 'a mirror', primaryKey: OTHER_HOST_KEY, role: 'mirror' as const },
  {
    host: 'a primary another host replaced',
    primaryKey: OTHER_HOST_KEY,
    role: 'read-only' as const,
  },
])('$host leaves the note once its folder is there', async ({ primaryKey, role }) => {
  const library = await openTestLibrary(role, { primaryKey });
  library.label();
  // An unplugged disk can leave an empty folder in the library's place.
  await library.checkFolder('offline');
  await nextTurn();
  expect(await readdir(library.root)).toEqual([]);

  await library.checkFolder('online');
  await vi.waitFor(async () => expect(await readdir(library.root)).toEqual([LIBRARY_COPY_NOTE]), {
    interval: 2,
  });
});

test('the primary takes the note out of its folder', async () => {
  const library = await openTestLibrary('primary', { primaryKey: HOST_KEY });
  await writeFile(path.join(library.root, LIBRARY_COPY_NOTE), '');
  library.label();
  await library.checkFolder('online');
  await vi.waitFor(async () => expect(await readdir(library.root)).toEqual([]), { interval: 2 });
});

test('a host that only shares a library writes nothing into it', async () => {
  const library = await openTestLibrary('read-only');
  library.label();
  await library.checkFolder('online');
  await nextTurn();
  expect(await readdir(library.root)).toEqual([]);
});
