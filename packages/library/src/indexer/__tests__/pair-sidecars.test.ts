import { countFileSystemCalls } from '#disk/__tests__/file-system-call-counter';
import type { ListedSidecar } from '#disk/sidecar-file';
import { diffSidecars, type PairableEntry, pairSidecars } from '#indexer/pair-sidecars';
import { folder } from '#library/__tests__/launches';
import { PhotoLibrary } from '#library/library';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

function entry(
  name: string,
  kind: PairableEntry['kind'] = 'image',
  folderId = 'Trips',
): PairableEntry {
  return { id: folderId === '.' ? name : `${folderId}/${name}`, kind, name };
}

function xmp(name: string, size = 320, modifiedMs = 1000, inode = '10'): ListedSidecar {
  return { inode, modifiedMs, name, size };
}

test('pairs sidecars with exact-filename precedence, RAW priority over JPEG, case insensitivity, and orphan ignoring', () => {
  const entries: PairableEntry[] = [
    // Exact `<filename>.xmp` wins over `<stem>.xmp`, without reassigning `<stem>.xmp` to sibling JPEG.
    entry('EXACT.CR3', 'file'),
    entry('EXACT.JPG', 'image'),
    // RAW + JPEG sharing one `<stem>.xmp`: RAW wins.
    entry('PAIR.JPG', 'image'),
    entry('PAIR.CR3', 'file'),
    // RAW + JPEG where JPEG has its own exact `<filename>.xmp` and RAW takes `<stem>.xmp`.
    entry('BOTH.NEF', 'file'),
    entry('BOTH.JPG', 'image'),
    // Non-RAW photo alone takes `<stem>.xmp`.
    entry('SOLO.jpg', 'image'),
    // Case-insensitive stem and exact-filename matches.
    entry('lower.dng', 'file'),
    entry('CaseExact.ARW', 'file'),
    // Non-photo entries never pair.
    entry('notes.txt', 'file'),
    entry('clip.mp4', 'video'),
    entry('album.jpg', 'directory'),
  ];
  const sidecars: ListedSidecar[] = [
    xmp('EXACT.CR3.xmp', 111),
    xmp('EXACT.xmp', 112),
    xmp('PAIR.xmp', 200),
    xmp('BOTH.JPG.xmp', 301),
    xmp('BOTH.xmp', 302),
    xmp('SOLO.XMP', 400),
    xmp('LOWER.XMP', 500),
    xmp('caseexact.arw.xmp', 600),
    xmp('orphan.xmp', 700),
    xmp('notes.xmp', 701),
    xmp('clip.xmp', 702),
    xmp('album.xmp', 703),
  ];

  const paired = pairSidecars(entries, sidecars);
  const byId = new Map(paired.map((sidecar) => [sidecar.id, sidecar.sidecarName]));

  expect(Object.fromEntries(byId)).toEqual({
    'Trips/BOTH.JPG': 'BOTH.JPG.xmp',
    'Trips/BOTH.NEF': 'BOTH.xmp',
    'Trips/CaseExact.ARW': 'caseexact.arw.xmp',
    'Trips/EXACT.CR3': 'EXACT.CR3.xmp',
    'Trips/PAIR.CR3': 'PAIR.xmp',
    'Trips/SOLO.jpg': 'SOLO.XMP',
    'Trips/lower.dng': 'LOWER.XMP',
  });
});

test('diffSidecars emits only changed upserts and skips clearSidecars for removed entries', () => {
  const same = {
    id: 'Trips/keep.cr3',
    sidecarInode: '1',
    sidecarModifiedMs: 1000,
    sidecarName: 'keep.xmp',
    sidecarSize: 100,
  };
  const editedBefore = {
    id: 'Trips/edit.cr3',
    sidecarInode: '2',
    sidecarModifiedMs: 1000,
    sidecarName: 'edit.xmp',
    sidecarSize: 100,
  };
  const editedAfter = { ...editedBefore, sidecarModifiedMs: 2000, sidecarSize: 150 };
  const sidecarGone = {
    id: 'Trips/unpaired.cr3',
    sidecarInode: '3',
    sidecarModifiedMs: 1000,
    sidecarName: 'unpaired.xmp',
    sidecarSize: 100,
  };
  const photoGone = {
    id: 'Trips/deleted.cr3',
    sidecarInode: '4',
    sidecarModifiedMs: 1000,
    sidecarName: 'deleted.xmp',
    sidecarSize: 100,
  };

  const { cleared, upserts } = diffSidecars(
    [same, editedBefore, sidecarGone, photoGone],
    [same, editedAfter],
    new Set(['Trips/deleted.cr3']),
  );
  expect(upserts).toEqual([editedAfter]);
  expect(cleared).toEqual(['Trips/unpaired.cr3']);
});

test('folder sync pairs sidecars with zero extra stat calls, hides .xmp from entries, and clears on removal', async () => {
  const root = await folder('sidecar-sync-');
  const xmpContent = `<x:xmpmeta xmlns:x="adobe:ns:meta/">
    <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
      <rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
        crs:ProcessVersion="15.4" crs:HasSettings="True" crs:Exposure2012="+1.00"/>
    </rdf:RDF>
  </x:xmpmeta>`;
  await Promise.all([
    writeFile(path.join(root, 'IMG_0001.CR3'), 'raw-bytes'),
    writeFile(path.join(root, 'IMG_0001.JPG'), 'jpg-bytes'),
    writeFile(path.join(root, 'IMG_0001.xmp'), xmpContent),
    writeFile(path.join(root, 'orphan.xmp'), xmpContent),
  ]);

  const library = PhotoLibrary.open(root);
  onTestFinished(() => library.close());

  // Pause background reads during the listing check so counts reflect folder indexing alone.
  library.scheduler.setPaused('user', true);
  const counter = countFileSystemCalls(root);
  try {
    await library.readFolder('.');
  } finally {
    counter.stop();
  }
  // 4 files on disk (CR3, JPG, paired xmp, orphan xmp): 1 stat per file, 0 extra stat calls.
  expect(counter.counts()).toEqual({ lstat: 1, readdir: 1, realpath: 1, stat: 4 });

  // `.xmp` files are never inserted into `entries`.
  const storedEntries = await library.catalog.call('numberedEntriesIn', '.');
  expect(storedEntries.map(({ id }) => id).toSorted()).toEqual(['IMG_0001.CR3', 'IMG_0001.JPG']);
  expect(await library.catalog.call('entryAdjustmentsAt', 'IMG_0001.CR3')).toMatchObject({
    readState: 0,
    sidecarName: 'IMG_0001.xmp',
    source: 'sidecar',
  });
  expect(await library.catalog.call('entryAdjustmentsAt', 'IMG_0001.JPG')).toBeNull();

  // Resume background work so AdjustmentsReader parses the paired sidecar.
  library.scheduler.setPaused('user', false);
  await library.adjustments.whenIdle();
  await library.catalog.committed();

  const parsed = await library.catalog.call('entryAdjustmentsAt', 'IMG_0001.CR3');
  expect(parsed?.readState).toBe(1);
  expect(parsed?.adjustmentsHash).toMatch(/^[0-9a-f]{32}$/u);
  expect((await library.listedEntry('IMG_0001.CR3'))?.adjustmentsHash).toBe(
    parsed?.adjustmentsHash,
  );

  // Removing the `.xmp` and re-reading the folder clears `entry_adjustments` and `adjustmentsHash`.
  await rm(path.join(root, 'IMG_0001.xmp'));
  library.forget(['.']);
  await library.readFolder('.');
  expect(await library.catalog.call('entryAdjustmentsAt', 'IMG_0001.CR3')).toBeNull();
  expect((await library.listedEntry('IMG_0001.CR3'))?.adjustmentsHash).toBeUndefined();
});

test('native folder reader pairs sidecars with zero per-entry stat calls', async () => {
  const root = await folder('sidecar-native-');
  await Promise.all([
    writeFile(path.join(root, 'shot.cr3'), 'raw'),
    writeFile(path.join(root, 'shot.xmp'), '<x:xmpmeta/>'),
  ]);

  const library = PhotoLibrary.open(root, { directoryReader: 'native' });
  onTestFinished(() => library.close());
  library.scheduler.setPaused('user', true);

  const counter = countFileSystemCalls(root);
  try {
    await library.readFolder('.');
  } finally {
    counter.stop();
  }
  expect(counter.counts()).toEqual({ lstat: 1, realpath: 1 });
  const storedEntries = await library.catalog.call('numberedEntriesIn', '.');
  expect(storedEntries.map(({ id }) => id)).toEqual(['shot.cr3']);
  expect(await library.catalog.call('entryAdjustmentsAt', 'shot.cr3')).toMatchObject({
    sidecarName: 'shot.xmp',
    source: 'sidecar',
  });
});
