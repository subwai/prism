import type {
  CopiedPage,
  HandOverThreadWork,
  ToShareThreadAPI,
  ToShareThreadData,
} from '#hosts/hand-over/thread-api';
import {
  type FileToHandOver,
  HandOverSource,
  HandOverTarget,
  STANDALONE_ROOT,
} from '@prism/catalog';
import { listedThumbnailKey } from '@prism/media';
import { DETAILS_FORMAT_VERSION, MAX_HAND_OVER_PAGE } from '@prism/sync';

// A hand-over from a host to the share needs no network: this Mac keeps a copy of the host's
// catalog, and the thumbnails it fetched of the host's photos in its own cache. Each page goes
// from the copy straight into this Mac's catalog of the share, where the share's details reader
// adopts each file its walk lists the same, and copies its thumbnail to the share file's key.

/** What a copy works with: the host's catalog, and this Mac's catalog of the share. */
export interface ShareCopySources {
  source: HandOverSource;
  target: HandOverTarget;
}

/**
 * The key this Mac caches a host photo's thumbnail under, as the host worker names it: by the
 * file's ID and the host's inode, as a host library has no paths on this Mac.
 */
function hostThumbnailKey(file: FileToHandOver): string {
  const { id, inode, modifiedMs, size } = file;
  return listedThumbnailKey({ file: id, inode, modifiedMs, size }, file.isVideo);
}

/** Copies the page after `resumeFrom` of the host's catalog into the share's. */
export function copyPageToShare(
  sources: ShareCopySources,
  page: { handOverId: string; resumeFrom: string },
): CopiedPage {
  const read = sources.source.readPage({ limit: MAX_HAND_OVER_PAGE, resumeFrom: page.resumeFrom });
  const kept = sources.target.keepPage({
    detailsFormat: DETAILS_FORMAT_VERSION,
    files: read.files.map((file) => ({
      exif: file.exif,
      modifiedMs: file.modifiedMs,
      path: file.id,
      size: file.size,
      thumbnailKey: hostThumbnailKey(file),
    })),
    handOverId: page.handOverId,
    isLast: read.isLast,
    resumeFrom: read.resumeFrom,
  });
  if (kept.kind === 'unreadable-format') {
    throw new Error('This Mac can’t read its own details format. Update Prism.');
  }
  return { files: read.files.length, isLast: read.isLast, resumeFrom: read.resumeFrom };
}

/** The hand-over thread's work for a hand-over from a host to the share. */
export function toShareWork(data: ToShareThreadData): HandOverThreadWork<ToShareThreadAPI> {
  const source = HandOverSource.open(data.hostCatalogFile, STANDALONE_ROOT);
  const target = source ? HandOverTarget.open(data.shareCatalogFile, data.shareRoot) : null;
  const sources = source && target ? { source, target } : null;
  const requireSources = () => {
    if (!sources) {
      throw new Error('This Mac’s copy of the host’s catalog holds no library.');
    }
    return sources;
  };
  return {
    api: {
      copyPage: (page) => copyPageToShare(requireSources(), page),
      countLeft: (resumeFrom) => requireSources().source.countLeft(resumeFrom),
      hasLibrary: () => sources !== null,
      state: () => requireSources().target.state(),
    },
    close: () => {
      source?.close();
      target?.close();
    },
  };
}
