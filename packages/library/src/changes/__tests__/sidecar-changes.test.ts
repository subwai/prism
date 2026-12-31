import { Share } from '#disk/share/share';
import { folder } from '#library/__tests__/launches';
import { PhotoLibrary } from '#library/library';
import { mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

function xmpWithExposure(exposure: string): string {
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/">
    <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
      <rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
        crs:ProcessVersion="15.4" crs:HasSettings="True" crs:Exposure2012="${exposure}"/>
    </rdf:RDF>
  </x:xmpmeta>`;
}

function inTrips(name: string) {
  return { id: `Trips/${name}`, parentId: 'Trips' };
}

test('watcher .xmp add, edit, and delete update entry_adjustments, re-parse, and report parent photo content changes', async () => {
  const root = await folder('sidecar-watcher-');
  await mkdir(path.join(root, 'Trips'));
  await Promise.all([
    writeFile(path.join(root, 'Trips', 'IMG_0001.CR3'), 'raw'),
    writeFile(path.join(root, 'Trips', 'IMG_0001.JPG'), 'jpg'),
  ]);

  const library = PhotoLibrary.open(root);
  onTestFinished(() => library.close());
  await library.readFolder('.');
  await library.readFolder('Trips');

  // 1. Add `.xmp` sidecar -> pairs with RAW (not JPG), never inserts `.xmp` in entries.
  const xmpFile = path.join(root, 'Trips', 'IMG_0001.xmp');
  await writeFile(xmpFile, xmpWithExposure('+1.00'));
  const added = await library.describeChanges([inTrips('IMG_0001.xmp')]);
  expect(added).toEqual([
    expect.objectContaining({
      contentChanged: true,
      folderContentsChanged: false,
      id: 'Trips/IMG_0001.CR3',
      parentId: 'Trips',
    }),
  ]);
  const storedEntries = await library.catalog.call('numberedEntriesIn', 'Trips');
  expect(storedEntries.map(({ id }) => id).toSorted()).toEqual([
    'Trips/IMG_0001.CR3',
    'Trips/IMG_0001.JPG',
  ]);

  await library.adjustments.whenIdle();
  await library.catalog.committed();
  const firstRow = await library.catalog.call('entryAdjustmentsAt', 'Trips/IMG_0001.CR3');
  expect(firstRow?.readState).toBe(1);
  expect(firstRow?.adjustmentsHash).toMatch(/^[0-9a-f]{32}$/u);
  expect((await library.listedEntry('Trips/IMG_0001.CR3'))?.adjustmentsHash).toBe(
    firstRow?.adjustmentsHash,
  );
  expect(await library.catalog.call('entryAdjustmentsAt', 'Trips/IMG_0001.JPG')).toBeNull();

  // 2. Edit `.xmp` sidecar -> resets read_state, re-parses to new hash, notifies parent photo.
  await writeFile(xmpFile, xmpWithExposure('+2.25'));
  const bumped = new Date(Date.now() + 5000);
  await utimes(xmpFile, bumped, bumped);
  const modified = await library.describeChanges([inTrips('IMG_0001.xmp')]);
  expect(modified).toEqual([
    expect.objectContaining({
      contentChanged: true,
      folderContentsChanged: false,
      id: 'Trips/IMG_0001.CR3',
      parentId: 'Trips',
    }),
  ]);

  await library.adjustments.whenIdle();
  await library.catalog.committed();
  const secondRow = await library.catalog.call('entryAdjustmentsAt', 'Trips/IMG_0001.CR3');
  expect(secondRow?.readState).toBe(1);
  expect(secondRow?.adjustmentsHash).toMatch(/^[0-9a-f]{32}$/u);
  expect(secondRow?.adjustmentsHash).not.toBe(firstRow?.adjustmentsHash);
  expect((await library.listedEntry('Trips/IMG_0001.CR3'))?.adjustmentsHash).toBe(
    secondRow?.adjustmentsHash,
  );

  // 3. Delete `.xmp` sidecar -> clears entry_adjustments & adjustmentsHash, notifies parent photo.
  await rm(xmpFile);
  const deleted = await library.describeChanges([inTrips('IMG_0001.xmp')]);
  expect(deleted).toEqual([
    expect.objectContaining({
      contentChanged: true,
      folderContentsChanged: false,
      id: 'Trips/IMG_0001.CR3',
      parentId: 'Trips',
    }),
  ]);
  expect(await library.catalog.call('entryAdjustmentsAt', 'Trips/IMG_0001.CR3')).toBeNull();
  expect((await library.listedEntry('Trips/IMG_0001.CR3'))?.adjustmentsHash).toBeUndefined();
});

test('watcher handles exact-filename fallback, ignores orphans, and keeps sidecars when share is offline', async () => {
  const root = await folder('sidecar-watcher-edge-');
  await mkdir(path.join(root, 'Trips'));
  await writeFile(path.join(root, 'Trips', 'IMG_0001.CR3'), 'raw');
  await writeFile(path.join(root, 'Trips', 'IMG_0001.xmp'), xmpWithExposure('+0.50'));

  let online = true;
  const share = new Share(() =>
    Promise.resolve(online ? { folderAtRoot: 'vol:1', state: 'online' } : { state: 'offline' }),
  );
  const library = PhotoLibrary.open(root, { share });
  onTestFinished(() => library.close());
  await library.readFolder('.');
  await library.readFolder('Trips');
  await library.adjustments.whenIdle();
  await library.catalog.committed();

  // Adding exact `<filename>.xmp` takes precedence over `<stem>.xmp`.
  const exactFile = path.join(root, 'Trips', 'IMG_0001.CR3.xmp');
  await writeFile(exactFile, xmpWithExposure('+1.75'));
  await library.describeChanges([inTrips('IMG_0001.CR3.xmp')]);
  expect(await library.catalog.call('entryAdjustmentsAt', 'Trips/IMG_0001.CR3')).toMatchObject({
    sidecarName: 'IMG_0001.CR3.xmp',
  });

  // Deleting exact `<filename>.xmp` falls back to `<stem>.xmp`.
  await rm(exactFile);
  await library.describeChanges([inTrips('IMG_0001.CR3.xmp')]);
  expect(await library.catalog.call('entryAdjustmentsAt', 'Trips/IMG_0001.CR3')).toMatchObject({
    sidecarName: 'IMG_0001.xmp',
  });

  // Orphan `.xmp` add/delete emits nothing.
  const orphanFile = path.join(root, 'Trips', 'orphan.xmp');
  await writeFile(orphanFile, xmpWithExposure('+1.00'));
  await expect(library.describeChanges([inTrips('orphan.xmp')])).resolves.toEqual([]);
  await rm(orphanFile);
  await expect(library.describeChanges([inTrips('orphan.xmp')])).resolves.toEqual([]);

  // Offline share must not clear existing sidecar rows.
  await rm(path.join(root, 'Trips', 'IMG_0001.xmp'));
  online = false;
  await share.check();
  await expect(library.describeChanges([inTrips('IMG_0001.xmp')])).resolves.toEqual([]);
  expect(await library.catalog.call('entryAdjustmentsAt', 'Trips/IMG_0001.CR3')).toMatchObject({
    sidecarName: 'IMG_0001.xmp',
  });
});
