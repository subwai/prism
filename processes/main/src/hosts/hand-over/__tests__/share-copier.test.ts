import { copyPageToShare } from '#hosts/hand-over/share-copier';
import type {
  FileToHandOver,
  HandOverPageToKeep,
  HandOverSource,
  HandOverTarget,
  KeptPage,
} from '@prism/catalog';
import { listedThumbnailKey } from '@prism/media';
import { DETAILS_FORMAT_VERSION } from '@prism/sync';
import { describe, expect, it } from 'vitest';

/** A photo as the host's catalog hands it over. */
const PHOTO: FileToHandOver = {
  entry: 1,
  exif: '{"camera":"Canon EOS R5"}',
  id: '2026/alpha.jpg',
  inode: '1001',
  isVideo: false,
  modifiedMs: 1_700_000_000_000,
  size: 2048,
};

/** A host catalog whose one page holds `PHOTO`. */
const SOURCE = {
  readPage: () => ({ files: [PHOTO], isLast: true, resumeFrom: '1:1' }),
} as unknown as HandOverSource;

/** A share catalog that answers `answer` to each page, and returns the pages it was given. */
function targetAnswering(answer: KeptPage): { target: HandOverTarget; kept: HandOverPageToKeep[] } {
  const kept: HandOverPageToKeep[] = [];
  const keepPage = (page: HandOverPageToKeep) => {
    kept.push(page);
    return answer;
  };
  return { kept, target: { keepPage } as unknown as HandOverTarget };
}

describe('copyPageToShare', () => {
  it('keeps each file by its path, under the key this Mac caches the host’s thumbnail of it', () => {
    const { kept, target } = targetAnswering({ kind: 'kept' });

    const copied = copyPageToShare(
      { source: SOURCE, target },
      { handOverId: 'from-attic', resumeFrom: '' },
    );

    expect(copied).toEqual({ files: 1, isLast: true, resumeFrom: '1:1' });
    expect(kept).toEqual([
      {
        detailsFormat: DETAILS_FORMAT_VERSION,
        files: [
          {
            exif: PHOTO.exif,
            modifiedMs: PHOTO.modifiedMs,
            path: '2026/alpha.jpg',
            size: 2048,
            thumbnailKey: listedThumbnailKey(
              { file: '2026/alpha.jpg', inode: '1001', modifiedMs: PHOTO.modifiedMs, size: 2048 },
              false,
            ),
          },
        ],
        handOverId: 'from-attic',
        isLast: true,
        resumeFrom: '1:1',
      },
    ]);
  });

  it('stops when the share’s catalog can’t read the details', () => {
    const { target } = targetAnswering({ kind: 'unreadable-format', readableFormats: [] });
    expect(() =>
      copyPageToShare({ source: SOURCE, target }, { handOverId: 'from-attic', resumeFrom: '' }),
    ).toThrow(/Update Prism/u);
  });
});
