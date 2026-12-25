import { isPhotoOrVideo, type TrashEntry } from '@prism/shared';
import path from 'node:path';

/** Files that belong to the photo or video of the same name, and go with it. */
const SIDECAR_EXTENSIONS = new Set(['.aae', '.xmp']);
/** The prefix of the files macOS writes beside others on disks it cannot keep metadata on. */
export const APPLE_DOUBLE = '._';

/** Per-folder lookup maps for finding the entries an attachment file belongs to in O(1) time. */
export interface FolderAttachments<Entry extends TrashEntry = TrashEntry> {
  /** Every sibling in the folder, keyed by its lowercased name, in original order. */
  byName: Map<string, Entry[]>;
  /** Photos and videos, keyed by both lowercased full name and lowercased stem, in order. */
  mediaByStem: Map<string, Entry[]>;
}

function addEntry<Entry>(index: Map<string, Entry[]>, key: string, entry: Entry) {
  const existing = index.get(key);
  if (existing) {
    existing.push(entry);
  } else {
    index.set(key, [entry]);
  }
}

/**
 * Indexes `siblings` once per folder so looking up every attachment's owners is O(1) per file
 * instead of scanning all siblings for each non-media file.
 */
export function indexFolderAttachments<Entry extends TrashEntry>(
  siblings: readonly Entry[],
): FolderAttachments<Entry> {
  const byName = new Map<string, Entry[]>();
  const mediaByStem = new Map<string, Entry[]>();
  for (const sibling of siblings) {
    const lower = sibling.name.toLocaleLowerCase();
    addEntry(byName, lower, sibling);
    if (isPhotoOrVideo(sibling)) {
      addEntry(mediaByStem, lower, sibling);
      const stem = path.parse(lower).name;
      if (stem !== lower) {
        addEntry(mediaByStem, stem, sibling);
      }
    }
  }
  return { byName, mediaByStem };
}

/** The entries `file` belongs to among its folder's: a sidecar's photo, or AppleDouble's file. */
export function ownersOf<Entry extends TrashEntry>(
  file: TrashEntry,
  attachments: FolderAttachments<Entry>,
): readonly Entry[] {
  const name = file.name.toLocaleLowerCase();
  if (name.startsWith(APPLE_DOUBLE)) {
    return attachments.byName.get(name.slice(APPLE_DOUBLE.length)) ?? [];
  }
  const extension = path.extname(name);
  if (!SIDECAR_EXTENSIONS.has(extension)) {
    return [];
  }
  // `IMG_1.xmp` and `IMG_1.jpg.xmp` both belong to `IMG_1.jpg`.
  const stem = name.slice(0, -extension.length);
  return attachments.mediaByStem.get(stem) ?? [];
}
