import { countFileSystemCalls } from '#disk/__tests__/file-system-call-counter';
import { LIBRARY_ID_FILE } from '#disk/library-identity';
import {
  type FolderReader,
  type FolderReadPart,
  readFolder,
  readFolderNative,
} from '#disk/read-folder';
import { entriesIn, folder } from '#library/__tests__/launches';
import { PhotoLibrary } from '#library/library';
import { PRISM_TRASH } from '@prism/media';
import type { PhotoEntry } from '@prism/shared';
import { mkdir, symlink, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

async function collectParts(reader: FolderReader, root: string, directoryId: string) {
  const parts: FolderReadPart[] = [];
  const resolve = (id: string) => Promise.resolve(path.join(root, id));
  for await (const part of reader(root, directoryId, {
    resolve,
    signal: new AbortController().signal,
  })) {
    parts.push(part);
  }
  return parts;
}

function entriesById(parts: FolderReadPart[]): Map<string, PhotoEntry> {
  return new Map(
    parts
      .filter((part): part is { kind: 'entry'; entry: PhotoEntry } => part.kind === 'entry')
      .map((part) => [part.entry.id, part.entry]),
  );
}

test('readFolderNative matches readFolder on files, folders, symlinks, and ignored files', async () => {
  const root = await folder('read-folder-native-');
  await writeFile(path.join(root, 'beach.jpg'), 'jpeg-bytes');
  await writeFile(path.join(root, 'clip.mp4'), 'video-bytes-here');
  await writeFile(path.join(root, 'notes.txt'), 'plain text');
  await mkdir(path.join(root, 'Trips'));
  // A folder with a photo extension must still be listed as a directory.
  await mkdir(path.join(root, 'folder.jpg'));
  await writeFile(path.join(root, 'Trips', 'inside.png'), 'png');

  // Ignored metadata files, Prism Trash, and library ID file must all be skipped.
  await writeFile(path.join(root, '.DS_Store'), 'mac');
  await writeFile(path.join(root, 'Thumbs.db'), 'win');
  await writeFile(path.join(root, 'desktop.ini'), 'ini');
  await mkdir(path.join(root, PRISM_TRASH));
  await writeFile(path.join(root, LIBRARY_ID_FILE), '{"version":1}');

  // Symlinks (valid and dangling) must be skipped without following them.
  if (process.platform !== 'win32') {
    await symlink(path.join(root, 'beach.jpg'), path.join(root, 'link.jpg'));
    await symlink('nowhere', path.join(root, 'dangling.jpg'));
  }

  // Windows lists a folder's modified time from a copy it keeps in the parent folder, and may not
  // update that copy when a file is added inside. Setting the times updates it.
  const modified = new Date('2026-01-02T03:04:05Z');
  for (const name of ['Trips', 'beach.jpg', 'clip.mp4', 'folder.jpg', 'notes.txt']) {
    await utimes(path.join(root, name), modified, modified);
  }

  const [nodeParts, nativeParts] = await Promise.all([
    collectParts(readFolder, root, '.'),
    collectParts(readFolderNative, root, '.'),
  ]);

  const nodeEntries = entriesById(nodeParts);
  const nativeEntries = entriesById(nativeParts);

  expect([...nativeEntries.keys()].toSorted()).toEqual([...nodeEntries.keys()].toSorted());
  expect([...nativeEntries.keys()].toSorted()).toEqual([
    'Trips',
    'beach.jpg',
    'clip.mp4',
    'folder.jpg',
    'notes.txt',
  ]);

  for (const [id, nodeEntry] of nodeEntries) {
    const nativeEntry = nativeEntries.get(id);
    expect(nativeEntry).toBeDefined();
    expect(nativeEntry?.name).toBe(nodeEntry.name);
    expect(nativeEntry?.parentId).toBe(nodeEntry.parentId);
    expect(nativeEntry?.kind).toBe(nodeEntry.kind);
    expect(nativeEntry?.metadata?.inode).toBe(nodeEntry.metadata?.inode);
    if (nodeEntry.kind === 'directory') {
      expect(nativeEntry?.metadata?.size).toBe(0);
    } else {
      expect(nativeEntry?.metadata?.size).toBe(nodeEntry.metadata?.size);
    }
    expect(nativeEntry?.metadata?.modifiedMs, id).toBe(modified.getTime());
    expect(nodeEntry.metadata?.modifiedMs, id).toBe(modified.getTime());
  }

  // Both end with matching folder-times.
  expect(nativeParts.at(-1)).toEqual(nodeParts.at(-1));

  // Subfolder listing produces matching relative entry IDs and parentId.
  const [nodeSub, nativeSub] = await Promise.all([
    collectParts(readFolder, root, 'Trips'),
    collectParts(readFolderNative, root, 'Trips'),
  ]);
  expect([...entriesById(nativeSub).keys()]).toEqual(['Trips/inside.png']);
  expect([...entriesById(nativeSub).keys()]).toEqual([...entriesById(nodeSub).keys()]);
});

test('readFolderNative makes zero per-entry stat or readdir calls', async () => {
  const root = await folder('read-folder-native-calls-');
  const fileCount = 20;
  await Promise.all(
    Array.from({ length: fileCount }, (_unused, index) =>
      writeFile(path.join(root, `photo-${index}.jpg`), `bytes-${index}`),
    ),
  );

  const counter = countFileSystemCalls(root);
  let parts: FolderReadPart[];
  try {
    parts = await collectParts(readFolderNative, root, '.');
  } finally {
    counter.stop();
  }

  expect(entriesById(parts).size).toBe(fileCount);
  // Only one lstat for the folder's own FolderTimes; listing goes through @prism/fs-native with
  // zero Node readdir or per-entry stat calls.
  expect(counter.counts()).toEqual({ lstat: 1 });
});

test('PhotoLibrary with directoryReader: "native" walks every folder with zero per-entry stat calls', async () => {
  const root = await folder('library-native-walk-');
  await mkdir(path.join(root, 'Trips', 'Day 1'), { recursive: true });
  await writeFile(path.join(root, 'cover.jpg'), 'cover');
  await writeFile(path.join(root, 'Trips', 'a.jpg'), 'a');
  await writeFile(path.join(root, 'Trips', 'Day 1', 'b.jpg'), 'b');

  const library = PhotoLibrary.open(root, { directoryReader: 'native' });
  try {
    const counter = countFileSystemCalls(root);
    try {
      await library.checkEveryFolder();
    } finally {
      counter.stop();
    }
    // 3 folders total (., Trips, Trips/Day 1): 1 realpath for root, 1 lstat per folder, 0 stat/readdir.
    expect(counter.counts()).toEqual({ lstat: 3, realpath: 1 });
    expect((await entriesIn(library, '.')).map(({ id }) => id)).toEqual(['Trips', 'cover.jpg']);
    expect((await entriesIn(library, 'Trips')).map(({ id }) => id)).toEqual([
      'Trips/Day 1',
      'Trips/a.jpg',
    ]);
    expect((await entriesIn(library, 'Trips/Day 1')).map(({ id }) => id)).toEqual([
      'Trips/Day 1/b.jpg',
    ]);
  } finally {
    await library.close();
  }
});

test('PhotoLibrary supports a custom directoryReader function', async () => {
  const root = await folder('library-custom-reader-');
  const seenFolders: string[] = [];
  const customReader: FolderReader = async function* customReader(
    libraryRoot,
    directoryId,
    options,
  ) {
    seenFolders.push(directoryId);
    yield* readFolderNative(libraryRoot, directoryId, options);
  };
  await writeFile(path.join(root, 'solo.jpg'), 'solo');

  const library = PhotoLibrary.open(root, { directoryReader: customReader });
  try {
    await library.checkEveryFolder();
    expect(seenFolders).toEqual(['.']);
    expect((await entriesIn(library, '.')).map(({ id }) => id)).toEqual(['solo.jpg']);
  } finally {
    await library.close();
  }
});
