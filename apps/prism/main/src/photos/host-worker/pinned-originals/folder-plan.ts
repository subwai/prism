import { isSameFile } from '#photos/host-worker/pinned-originals/copies-folder';
import type { NumberedCatalogEntry } from '@prism/catalog';
import { nameOf, type PinnedCounts } from '@prism/shared';

/** Something in a folder of copies, as listed on this Mac's disk. */
export interface LocalItem {
  name: string;
  kind: 'file' | 'folder';
  size: number;
  mtimeMs: number;
}

/** A photo or video to keep a copy of. */
export interface WantedFile {
  /** Its number in the host's catalog, which names it to the host. */
  entry: number;
  id: string;
  size: number;
  modifiedMs: number;
}

/** What to do in one pinned folder to make its copies match what its catalog folder holds. */
export interface FolderPlan {
  /** The names of copies and folders here that the folder doesn't hold, to delete. */
  toDelete: string[];
  /**
   * The photos and videos with no copy here, or a copy of an older version, which stays until
   * the new one replaces it, so it still shows while no host can be reached.
   */
  toDownload: WantedFile[];
  /** The IDs of the folders inside, to go through next. */
  subfolders: string[];
  /** The photos and videos the folder holds, and how many of them have an up-to-date copy. */
  counts: PinnedCounts;
}

/** A name as a Mac's disk compares names: ignoring case and how accents are encoded. */
function foldedName(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

/**
 * The listed entries whose names no other entry of the folder shares once folded. A Mac's disk
 * can hold only one of `IMG_1.JPG` and `img_1.jpg`, so a host folder holding both keeps neither
 * here; they still show, streamed from the host.
 */
function withoutFoldedTwins(listed: NumberedCatalogEntry[]): NumberedCatalogEntry[] {
  const seen = new Map<string, number>();
  for (const entry of listed) {
    const folded = foldedName(nameOf(entry.id));
    seen.set(folded, (seen.get(folded) ?? 0) + 1);
  }
  return listed.filter((entry) => seen.get(foldedName(nameOf(entry.id))) === 1);
}

/** The photo or video `entry` as a file to keep, or `null` if it isn't one, or isn't read yet. */
function wantedFileOf(entry: NumberedCatalogEntry): WantedFile | null {
  const isMedia = entry.kind === 'image' || entry.kind === 'video';
  if (!isMedia || entry.size === null || entry.modifiedMs === null) {
    return null;
  }
  return { entry: entry.entry, id: entry.id, modifiedMs: entry.modifiedMs, size: entry.size };
}

/**
 * Plans one pinned folder from what its catalog folder lists and what its folder of copies holds.
 * Only photos and videos are kept; other files show from the host as before.
 */
export function planFolder(listed: NumberedCatalogEntry[], local: LocalItem[]): FolderPlan {
  const kept = withoutFoldedTwins(listed);
  const wanted = new Map<string, WantedFile>();
  const subfolders = new Map<string, string>();
  for (const entry of kept) {
    if (entry.kind === 'directory') {
      subfolders.set(nameOf(entry.id), entry.id);
      continue;
    }
    const file = wantedFileOf(entry);
    if (file) {
      wanted.set(nameOf(entry.id), file);
    }
  }

  const counts: PinnedCounts = { heldBytes: 0, heldFiles: 0, wantedBytes: 0, wantedFiles: 0 };
  const toDelete: string[] = [];
  const current = new Set<string>();
  for (const item of local) {
    const file = wanted.get(item.name);
    if (item.kind === 'folder' ? !subfolders.has(item.name) : !file) {
      toDelete.push(item.name);
    } else if (file && item.kind === 'file' && isSameFile(item, file)) {
      current.add(item.name);
    }
  }

  const toDownload: WantedFile[] = [];
  for (const [name, file] of wanted) {
    counts.wantedFiles += 1;
    counts.wantedBytes += file.size;
    if (current.has(name)) {
      counts.heldFiles += 1;
      counts.heldBytes += file.size;
    } else {
      toDownload.push(file);
    }
  }
  return { counts, subfolders: [...subfolders.values()], toDelete, toDownload };
}
