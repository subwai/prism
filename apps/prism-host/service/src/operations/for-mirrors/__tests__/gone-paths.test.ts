import { MEDIA, openPrimaryLibrary } from '#notes/__tests__/primary-library';
import { findGonePaths } from '#operations/for-mirrors/gone-paths';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, vi } from 'vitest';

test('says what is neither in the catalog nor on the disk', async () => {
  const { root, runtime } = await openPrimaryLibrary({ 'Trips/beach.jpg': MEDIA.photo });
  await mkdir(path.join(root, '.prism-trash'));
  await writeFile(path.join(root, '.prism-trash/old.jpg'), MEDIA.photo);
  const asked = [
    '.prism-trash/old.jpg',
    'Trips',
    'Trips/beach.jpg',
    'Trips/beach.jpg/inside.jpg',
    'Trips/gone.jpg',
  ];
  expect(await findGonePaths(runtime, asked)).toEqual([
    'Trips/beach.jpg/inside.jpg',
    'Trips/gone.jpg',
  ]);

  vi.spyOn(runtime, 'checkOnline').mockResolvedValue(false);
  expect(await findGonePaths(runtime, asked)).toBeNull();
});
