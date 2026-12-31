import { testTempDirectory } from '#photos/host-worker/__tests__/loopback-wire';
import { createMemoryCatalogStore } from '#photos/host-worker/__tests__/memory-catalog-store';
import { copyPathOf } from '#photos/host-worker/pinned-originals/copies-folder';
import { HeldCopies } from '#photos/host-worker/pinned-originals/held-copies';
import { convertedPhoto } from '@prism/media';
import type { PhotoEntry } from '@prism/shared';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

// The media package tests the rendering itself.
vi.mock(import('@prism/media'), async (importOriginal) => ({
  ...(await importOriginal()),
  convertedPhoto: vi.fn<typeof convertedPhoto>(() =>
    Promise.resolve({ data: Buffer.from('rendered here'), type: 'image/jpeg' }),
  ),
}));

const crop = { angle: 0, bottom: 0.9, left: 0.1, right: 0.8, top: 0.2 };

function photo(name: string): PhotoEntry {
  const metadata = { accessedMs: 1, createdMs: 1, modifiedMs: 1, size: 3 };
  return { id: `Trips/${name}`, kind: 'image', metadata, name, parentId: 'Trips' };
}

test('with no host in reach, a pinned photo shows the edits this Mac’s catalog has', async () => {
  const directory = await testTempDirectory('prism-held-copies-');
  const catalogStore = createMemoryCatalogStore({ outboxFile: path.join(directory, 'outbox.db') });
  onTestFinished(() => catalogStore.close());
  await catalogStore.withCatalog((catalog) => {
    catalog.write({ entries: [photo('edited.jpg'), photo('plain.jpg')], kind: 'list' });
    catalog.write({
      adjustments: [
        {
          adjustmentsHash: 'abc123',
          adjustmentsJson: JSON.stringify({ crop, hasSettings: true, schemaVersion: 1 }),
          hasUnsupported: false,
          id: 'Trips/edited.jpg',
          readState: 1,
          source: 'embedded',
        },
      ],
      kind: 'storeAdjustments',
    });
    return catalog.committed();
  });
  await mkdir(path.join(directory, 'Trips'));
  await writeFile(copyPathOf(directory, 'Trips/edited.jpg'), 'jpg');
  await writeFile(copyPathOf(directory, 'Trips/plain.jpg'), 'jpg');
  const copies = new HeldCopies({
    catalogStore,
    copiesFolder: directory,
    pinnedFolders: () => ['Trips'],
  });

  const shown = await copies.originalToShow('Trips/edited.jpg', 'full');
  expect(shown).toMatchObject({ kind: 'bytes', type: 'image/jpeg' });
  expect(convertedPhoto).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    expect.objectContaining({
      adjustments: { hash: 'abc123', settings: { crop, hasSettings: true, schemaVersion: 1 } },
      file: copyPathOf(directory, 'Trips/edited.jpg'),
    }),
    'full',
  );
  // Before its edits, the photo is its own file, which the window shows as it is.
  await expect(copies.originalToShow('Trips/edited.jpg', 'full', true)).resolves.toEqual({
    file: copyPathOf(directory, 'Trips/edited.jpg'),
    kind: 'file',
  });
  await expect(copies.originalToShow('Trips/plain.jpg', 'full')).resolves.toMatchObject({
    kind: 'file',
  });
});
