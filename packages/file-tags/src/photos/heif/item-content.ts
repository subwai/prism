import type { Replacement } from '#file-replacements';
import type { Item } from '#photos/heif/item-list';
import type { ItemLocation } from '#photos/heif/item-locations';
import { type PhotoItems, requiredBoxOf } from '#photos/heif/photo-items';
import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';

// The content of a HEIF photo's items, by the runs of bytes of the file that hold it.

/** The most metadata read into memory at once, far more than any real packet. */
const MAX_METADATA_BYTES = 64 * 1024 * 1024;

/** A run of bytes of the file. */
export interface ByteRun {
  position: number;
  length: number;
}

/** The bytes from `position`, refused if the file ends before `length` of them. */
async function readWhole(file: WindowedFile, { length, position }: ByteRun): Promise<Buffer> {
  const bytes = position < file.size ? await file.read(position, length) : Buffer.alloc(0);
  if (bytes.length < length) {
    refuse('The photo is cut short.');
  }
  return bytes;
}

/** Where in the file the content of the item at `location` is, less its empty runs. */
export function runsOf({ boxes }: PhotoItems, { extents, holder }: ItemLocation): ByteRun[] {
  const runs = extents
    .filter(({ length }) => length > 0)
    .map(({ length, offset }) => ({ length, position: offset }));
  switch (holder) {
    case 'file': {
      return runs;
    }
    case 'idat': {
      const { contentStart, end } = requiredBoxOf(boxes, 'idat');
      return runs.map(({ length, position }) => {
        if (contentStart + position + length > end) {
          refuse('An item of the photo runs past the end of what holds it.');
        }
        return { length, position: contentStart + position };
      });
    }
    default: {
      return holder satisfies never;
    }
  }
}

/** Where in the file the content of `item` is. */
export function runsOfItem(photo: PhotoItems, { id }: Item): ByteRun[] {
  const location = photo.locations.find((each) => each.id === id);
  return runsOf(photo, location ?? refuse('The photo doesn’t say where its metadata is.'));
}

/** What puts `content` in the place of the content in `runs`, which is as long. */
export function replacementsOfContent(runs: ByteRun[], content: Buffer): Replacement[] {
  let start = 0;
  return runs.map(({ length, position }) => {
    const bytes = content.subarray(start, start + length);
    start += length;
    return { bytes, length, position };
  });
}

/** How many bytes `runs` take. */
export function lengthOf(runs: ByteRun[]): number {
  let total = 0;
  for (const { length } of runs) {
    total += length;
  }
  return total;
}

/** Whether two runs have some of the same bytes. */
export function doRunsOverlap(one: ByteRun, other: ByteRun): boolean {
  return one.position < other.position + other.length && other.position < one.position + one.length;
}

/** The content held in `runs`, one after another. */
export async function readRuns(file: WindowedFile, runs: ByteRun[]): Promise<Buffer> {
  if (lengthOf(runs) > MAX_METADATA_BYTES) {
    refuse('The photo’s metadata is too large.');
  }
  const contents: Buffer[] = [];
  for (const run of runs) {
    contents.push(await readWhole(file, run));
  }
  return Buffer.concat(contents);
}
