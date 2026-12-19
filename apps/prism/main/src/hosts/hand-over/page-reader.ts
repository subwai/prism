import type {
  HandOverThreadWork,
  ToHostThreadAPI,
  ToHostThreadData,
} from '#hosts/hand-over/thread-api';
import { type FileToHandOver, HandOverSource } from '@prism/catalog';
import { listedThumbnailKey, thumbnailFile } from '@prism/media';
import { fileOfEntry } from '@prism/shared/entry-files';
import {
  type HandedOverFile,
  MAX_HAND_OVER_PAGE,
  MAX_THUMBNAIL_BASE64,
  type PageToHandOver,
} from '@prism/sync';
import { readFile } from 'node:fs/promises';

/** Where the pages a Mac hands over come from: its catalog of the share, and its thumbnails. */
export interface PageSources {
  source: HandOverSource;
  /** The share's library folder, which names the files whose thumbnails the cache holds. */
  root: string;
  /** The thumbnail cache's folder. */
  thumbnailDirectory: string;
}

/**
 * The page after `resumeFrom` of what this Mac's catalog of the share read, each file with the
 * thumbnail this Mac made of it, if the cache still has one.
 */
export async function readPageToHandOver(
  sources: PageSources,
  resumeFrom: string,
): Promise<PageToHandOver> {
  const page = sources.source.readPage({ limit: MAX_HAND_OVER_PAGE, resumeFrom });
  const files = await Promise.all(page.files.map((file) => handedOverFile(sources, file)));
  return { files, isLast: page.isLast, resumeFrom: page.resumeFrom };
}

/** `file` as a hand-over sends it. */
async function handedOverFile(sources: PageSources, file: FileToHandOver): Promise<HandedOverFile> {
  const handedOver = {
    details: file.exif,
    modifiedTimeMs: file.modifiedMs,
    path: file.id,
    sizeBytes: file.size,
  };
  const thumbnail = await cachedThumbnailOf(sources, file);
  return thumbnail ? { ...handedOver, thumbnail } : handedOver;
}

/**
 * The thumbnail the cache holds of `file`, under the key this Mac made it under, or `null` if
 * there is none or it is too large to send, so the host makes its own when asked.
 */
async function cachedThumbnailOf(
  sources: PageSources,
  file: FileToHandOver,
): Promise<{ bytes: string; key: string } | null> {
  const listed = {
    file: fileOfEntry(sources.root, file.id),
    inode: file.inode,
    modifiedMs: file.modifiedMs,
    size: file.size,
  };
  const key = listedThumbnailKey(listed, file.isVideo);
  const bytes = await readFile(thumbnailFile(sources.thumbnailDirectory, key)).catch(() => null);
  const base64 = bytes?.toString('base64');
  return base64 && base64.length <= MAX_THUMBNAIL_BASE64 ? { bytes: base64, key } : null;
}

/** The hand-over thread's work for a hand-over of this Mac's catalog of the share to a host. */
export function toHostWork(data: ToHostThreadData): HandOverThreadWork<ToHostThreadAPI> {
  const { root, thumbnailDirectory } = data;
  const source = HandOverSource.open(data.catalogFile, root);
  return {
    api: {
      countLeft: (resumeFrom) => source?.countLeft(resumeFrom) ?? 0,
      hasLibrary: () => source !== null,
      readPage: (resumeFrom) => {
        if (!source) {
          throw new Error('This Mac’s catalog holds no library at that folder.');
        }
        return readPageToHandOver({ root, source, thumbnailDirectory }, resumeFrom);
      },
    },
    close: () => source?.close(),
  };
}
