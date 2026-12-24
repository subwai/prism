import { folderLocation } from '@prism/library';
import { PRISM_MIRROR } from '@prism/media';
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type InferOutput,
  literal,
  parseJson,
  pipe,
  safeParse,
  strictObject,
  string,
} from 'valibot';

// The folder that holds a mirror's copy of the library. A mirror replaces and deletes files in it,
// so it may only be a folder that was empty when the mirror took it, never a library someone
// already has. The one exception is the old primary's own folder, once an owner has confirmed it. A
// file inside says which mirror the folder belongs to.

/** Which library a mirror copies, and which host the mirror is. */
export type MirrorIdentity = Pick<InferOutput<typeof MarkerSchema>, 'libraryId' | 'mirrorHostId'>;

const MARKER_VERSION = 1;

const MarkerSchema = strictObject({
  libraryId: string(),
  mirrorHostId: string(),
  version: literal(MARKER_VERSION),
});

/**
 * What systems put at the top of a disk on their own, so a disk holding only these is empty. They
 * are no part of a library, and some can't even be read.
 */
export const SYSTEM_NAMES = new Set([
  '$RECYCLE.BIN',
  '.DS_Store',
  '.Spotlight-V100',
  '.TemporaryItems',
  '.Trashes',
  '.fseventsd',
  'System Volume Information',
  'Thumbs.db',
  'desktop.ini',
  'lost+found',
]);

/**
 * Makes `folder`, if it isn't there, and takes it for this mirror. Returns `false`, and leaves it
 * alone, if it holds anything that isn't this mirror's.
 */
export async function claimMirrorFolder(
  folder: string,
  identity: MirrorIdentity,
): Promise<boolean> {
  await mkdir(folder, { recursive: true });
  if (await isMirrorFolder(folder, identity)) {
    return true;
  }
  const names = await readdir(folder);
  if (names.some((name) => !SYSTEM_NAMES.has(name))) {
    return false;
  }
  await markMirrorFolder(folder, identity);
  return true;
}

/** Makes `folder` this mirror's, whatever it holds; the mirror then replaces and deletes files in it. */
export async function markMirrorFolder(folder: string, identity: MirrorIdentity): Promise<void> {
  await mkdir(path.join(folder, PRISM_MIRROR), { recursive: true });
  await writeFile(markerFile(folder), JSON.stringify({ ...identity, version: MARKER_VERSION }), {
    flush: true,
  });
}

/** Whether `folder` is on a network share, whose files aren't this host's own to mirror into. */
export async function isOnNetworkShare(folder: string): Promise<boolean> {
  return (await folderLocation(await realpath(folder))) === 'network';
}

/**
 * Whether `folder` is there and belongs to this mirror. Where a disk was unplugged the system may
 * leave an empty folder, which must not be taken for a library with every file deleted.
 */
export async function isMirrorFolder(folder: string, identity: MirrorIdentity): Promise<boolean> {
  let text: string;
  try {
    text = await readFile(markerFile(folder), 'utf8');
  } catch {
    return false;
  }
  const marker = safeParse(pipe(string(), parseJson(), MarkerSchema), text);
  return (
    marker.success &&
    marker.output.libraryId === identity.libraryId &&
    marker.output.mirrorHostId === identity.mirrorHostId
  );
}

function markerFile(folder: string): string {
  return path.join(folder, PRISM_MIRROR, 'mirror.json');
}

/** Where the file being downloaded is, until it is whole. */
export function incomingFolder(folder: string): string {
  return path.join(folder, PRISM_MIRROR, 'incoming');
}

/** Where files the mirror replaced or deleted are, by the day. */
export function keptFolder(folder: string): string {
  return path.join(folder, PRISM_MIRROR, 'kept');
}
