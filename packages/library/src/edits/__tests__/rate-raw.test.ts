import { rateEntryWithRanges } from '#edits/rating';
import { folder, launch } from '#library/__tests__/launches';
import type { Rating } from '@prism/shared';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

/** A Lightroom sidecar with a develop edit, keywords and `rating` as Lightroom writes it. */
function lightroomSidecar(rating: string): string {
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:xmp="http://ns.adobe.com/xap/1.0/"
    xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"${rating}
   crs:ProcessVersion="15.4"
   crs:Exposure2012="+1.25">
   <dc:subject><rdf:Bag><rdf:li>Skärgård</rdf:li></rdf:Bag></dc:subject>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
`;
}

/** A library of `files`, by name and content, which the catalog has read. */
async function libraryOf(files: Record<string, string>) {
  const root = await folder('rate-raw-');
  const inLibrary = (name: string) => path.join(root, name);
  await Promise.all(Object.entries(files).map(([name, text]) => writeFile(inLibrary(name), text)));
  const library = launch(root, await folder('rate-raw-catalog-'));
  await library.readFolder('.');
  return {
    library,
    names: async () => (await readdir(root)).toSorted(),
    rate: (entryId: string, stars: Rating | null) =>
      rateEntryWithRanges({
        carryThumbnail: () => Promise.resolve(),
        entryId,
        library,
        stars,
      }),
    read: (name: string) => readFile(inLibrary(name), 'utf8'),
    timeOf: async (name: string) => (await stat(inLibrary(name))).mtimeMs,
  };
}

test('rating a RAW photo makes a sidecar, and leaves the photo’s own file alone', async () => {
  const { library, names, rate, read, timeOf } = await libraryOf({ 'IMG_1.CR3': 'raw bytes' });
  const takenAt = await timeOf('IMG_1.CR3');

  await expect(rate('IMG_1.CR3', 4)).resolves.toMatchObject({
    changedRanges: [],
    entry: { id: 'IMG_1.CR3', rating: 4 },
    sidecar: { before: null, id: 'IMG_1.xmp' },
  });

  expect(await names()).toEqual(['IMG_1.CR3', 'IMG_1.xmp']);
  expect(await read('IMG_1.xmp')).toContain('xmp:Rating="4"');
  expect(await read('IMG_1.CR3')).toBe('raw bytes');
  expect(await timeOf('IMG_1.CR3')).toBe(takenAt);
  // The catalog has the sidecar as written, so neither the reader nor the watcher takes it up again.
  expect(await library.catalog.call('unreadAdjustments', 0, 10)).toEqual([]);
  expect(await library.describeChanges([{ id: 'IMG_1.xmp', parentId: '.' }])).toEqual([]);
});

test('rating a RAW photo changes only the rating in its sidecar', async () => {
  const { library, rate, read } = await libraryOf({
    'a.ARW': 'raw bytes',
    'a.xmp': lightroomSidecar('\n   xmp:Rating="2"'),
  });

  await rate('a.ARW', 5);
  expect(await read('a.xmp')).toBe(lightroomSidecar('\n   xmp:Rating="5"'));
  expect((await library.listedEntry('a.ARW'))?.rating).toBe(5);

  await rate('a.ARW', null);
  expect(await read('a.xmp')).toBe(lightroomSidecar(''));
  expect((await library.listedEntry('a.ARW'))?.rating).toBeUndefined();
  expect(await read('a.ARW')).toBe('raw bytes');
});

test('clearing the rating of a RAW photo with no sidecar writes nothing', async () => {
  const { names, rate } = await libraryOf({ 'a.NEF': 'raw bytes' });

  await expect(rate('a.NEF', null)).resolves.toMatchObject({ sidecar: null });

  expect(await names()).toEqual(['a.NEF']);
});

test('a RAW photo doesn’t take the sidecar name of another of the same name', async () => {
  const { names, rate } = await libraryOf({ 'a.ARW': 'one', 'a.CR3': 'two' });

  await rate('a.ARW', 3);
  await rate('a.CR3', 5);

  expect(await names()).toHaveLength(4);
});

test('a sidecar that isn’t XMP is left as it is, and the rating refused', async () => {
  const { rate, read } = await libraryOf({ 'a.ARW': 'raw bytes', 'a.xmp': 'not XMP' });

  await expect(rate('a.ARW', 3)).rejects.toThrow(/could not be rated/u);

  expect(await read('a.xmp')).toBe('not XMP');
});

test('a photo shows the rating and keywords its sidecar has once it is read', async () => {
  const { library } = await libraryOf({
    'a.ARW': 'raw bytes',
    'a.xmp': lightroomSidecar('\n   xmp:Rating="2"'),
  });

  library.details.start();
  await Promise.all([library.adjustments.whenIdle(), library.details.whenIdle()]);

  expect(await library.listedEntry('a.ARW')).toMatchObject({
    exif: { tags: ['Skärgård'] },
    rating: 2,
  });
});
