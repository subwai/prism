import { moveModifiedTimeForward } from '#photos/modified-time';
import { refillNewPhoto } from '#photos/photo-tags';
import type { TagChanges, TagOptions } from '#tags';
import { refuse } from '#tags-error';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { access, copyFile, open, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';

// Changes a photo's tags by making a new photo beside it, and then giving that the old one's name,
// which the system does in one step. So whatever goes wrong, a power cut included, the photo is
// either as it was or has its new tags, never half of each.

/** How often to try to put the new photo in place, and how long to wait before each new try. */
const RENAME_TRIES = 5;
const RENAME_WAIT_MS = 100;

/** What Windows says when another program has the photo open, as a virus scanner has for a moment. */
const IN_USE = new Set(['EACCES', 'EBUSY', 'EPERM']);

/** A free name beside `photo` that starts with a dot, so file managers and photo apps skip it. */
function newFileBeside(photo: string): string {
  return path.join(path.dirname(photo), `.file-tags-new-${randomUUID()}`);
}

/**
 * Copies `photo` to `copy` with what the system keeps about it. The new photo is then written over
 * the copy, so it keeps that too. On a Mac those are its creation date and Finder's tags, which
 * Node's own copy loses, so the system's `cp` makes it: `-p` keeps them, and `-c` has the disk
 * share the contents between the two instead of copying them, where it can.
 */
async function copyWithAttributes(photo: string, copy: string): Promise<void> {
  await (process.platform === 'darwin'
    ? promisify(execFile)('/bin/cp', ['-cp', photo, copy])
    : copyFile(photo, copy, constants.COPYFILE_EXCL));
}

/** Whether two photos are the same, byte for byte. Only photos of one size are read. */
async function areSamePhotos(one: string, other: string): Promise<boolean> {
  if ((await stat(one)).size !== (await stat(other)).size) {
    return false;
  }
  const [oneBytes, otherBytes] = await Promise.all([readFile(one), readFile(other)]);
  return oneBytes.equals(otherBytes);
}

/** Moves the new photo's modified time past the old one's, and waits until the disk holds it all. */
async function finishNewPhoto(newFile: string, before: Stats): Promise<void> {
  const handle = await open(newFile, 'r+');
  try {
    await moveModifiedTimeForward(handle, before);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Refuses to replace a photo that is no longer as it was in `before`. */
async function refuseIfChanged(photo: string, before: Stats): Promise<void> {
  const now = await stat(photo);
  if (now.mtimeMs !== before.mtimeMs || now.size !== before.size || now.ino !== before.ino) {
    refuse('The photo changed while its tags were being written.');
  }
}

/** Gives the new file the photo's name, in place of the photo. */
async function putInPlace(newFile: string, photo: string): Promise<void> {
  for (let tried = 1; ; tried += 1) {
    try {
      await rename(newFile, photo);
      return;
    } catch (error) {
      const isInUse =
        process.platform === 'win32' && IN_USE.has((error as NodeJS.ErrnoException).code ?? '');
      if (!isInUse || tried === RENAME_TRIES) {
        throw error;
      }
    }
    await wait(RENAME_WAIT_MS);
  }
}

/**
 * Makes `changes` to the tags of `photo` by putting a new photo in its place, whose tags were read
 * back first. A photo that already has them is left alone. Rejects with a `TagsError` for a photo
 * that can't be changed safely, or that another program changes meanwhile, leaving it as it was.
 */
export async function replacePhotoWithTags(
  photo: string,
  changes: TagChanges,
  options: TagOptions,
): Promise<void> {
  // A link stays a link: the photo it points to is the one replaced.
  const file = await realpath(photo);
  // Replacing a file needs no permission to write it, so a write-protected photo is refused here.
  await access(file, constants.W_OK);
  const before = await stat(file);
  const newFile = newFileBeside(file);
  try {
    await copyWithAttributes(file, newFile);
    await refillNewPhoto({ ...options, changes, newFile, photo: file });
    if (await areSamePhotos(file, newFile)) {
      return;
    }
    await finishNewPhoto(newFile, before);
    await refuseIfChanged(file, before);
    await putInPlace(newFile, file);
  } finally {
    // It is only still there if it wasn't put in place.
    await rm(newFile, { force: true });
  }
}
