import { readPageToHandOver } from '#hosts/hand-over/page-reader';
import type { FileToHandOver, HandOverSource } from '@prism/catalog';
import { listedThumbnailKey, thumbnailFile } from '@prism/media';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = '/Volumes/photos';
let thumbnailDirectory = '';

afterEach(async () => {
  await rm(thumbnailDirectory, { force: true, recursive: true });
});

/** A photo as this Mac's catalog hands it over. */
function photo(id: string, entry: number): FileToHandOver {
  return {
    entry,
    exif: '{"camera":"Canon EOS R5"}',
    id,
    inode: String(1000 + entry),
    isVideo: false,
    modifiedMs: 1_700_000_000_000,
    size: 2048,
  };
}

/** A catalog whose one page holds `files`. */
function sourceOf(files: FileToHandOver[]): HandOverSource {
  const page = { files, isLast: true, resumeFrom: '1:2' };
  return { readPage: () => page } as unknown as HandOverSource;
}

describe('readPageToHandOver', () => {
  it('sends each file’s details, with the thumbnail the cache holds of it', async () => {
    thumbnailDirectory = await mkdtemp(path.join(tmpdir(), 'prism-hand-over-thumbnails-'));
    const cached = photo('2026/alpha.jpg', 1);
    const key = listedThumbnailKey(
      { file: path.join(ROOT, '2026', 'alpha.jpg'), ...cached },
      false,
    );
    const file = thumbnailFile(thumbnailDirectory, key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, 'webp bytes');

    const page = await readPageToHandOver(
      { root: ROOT, source: sourceOf([cached, photo('2026/beta.jpg', 2)]), thumbnailDirectory },
      '',
    );

    expect(page).toEqual({
      files: [
        {
          details: cached.exif,
          modifiedTimeMs: cached.modifiedMs,
          path: '2026/alpha.jpg',
          sizeBytes: 2048,
          thumbnail: { bytes: Buffer.from('webp bytes').toString('base64'), key },
        },
        {
          details: cached.exif,
          modifiedTimeMs: cached.modifiedMs,
          path: '2026/beta.jpg',
          sizeBytes: 2048,
        },
      ],
      isLast: true,
      resumeFrom: '1:2',
    });
  });
});
