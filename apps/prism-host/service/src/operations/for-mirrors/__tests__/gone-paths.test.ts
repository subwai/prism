import type { HostLibraryRuntime } from '#library/host-library';
import { makeTempFolder } from '#notes/uploads/__tests__/upload-temp';
import { findGonePaths } from '#operations/for-mirrors/gone-paths';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

test('says what is neither in the catalog nor on the disk', async () => {
  const root = await makeTempFolder('prism-gone-paths-');
  await mkdir(path.join(root, 'Trips'));
  await writeFile(path.join(root, 'Trips/beach.jpg'), 'photo');
  await mkdir(path.join(root, '.prism-trash'));
  await writeFile(path.join(root, '.prism-trash/old.jpg'), 'photo');

  const catalogPaths = new Set(['Trips', 'Trips/beach.jpg']);
  let online = true;
  const runtime = {
    checkOnline: () => Promise.resolve(online),
    isInCatalog: (entryPath: string) => catalogPaths.has(entryPath),
    library: { root },
  } as unknown as HostLibraryRuntime;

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

  online = false;
  expect(await findGonePaths(runtime, asked)).toBeNull();
});
