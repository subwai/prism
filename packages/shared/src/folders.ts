import type { PhotoMetadata } from '#photos';

/**
 * The folders the user opened or closed by hand in the sidebar's tree, by ID. The tree restores
 * them the next time the same library opens.
 */
export type OpenedFolders = [id: string, open: boolean][];

/** What a folder's tile shows about what is inside it, as the catalog knows it. */
export interface FolderSummary {
  hasEntries: boolean;
  hasSubfolders: boolean;
  /**
   * Up to four photos and videos to show as the folder's cover, best first. If one has no
   * thumbnail, the next one takes its place. They come from the folder itself or, if it has no
   * photos of its own, from the first folder inside it, by name, that has some.
   */
  covers: FolderCover[];
  /** Whether the catalog has read the whole folder, so this summary is final. */
  read: boolean;
}

/**
 * One of a folder's covers: only what finds its thumbnail in the cache. A folder's tile needs
 * no more, and leaving out the rest, such as the photo's details, makes a page of folders a
 * third smaller. Read the whole photo by its `id` when it is needed, as a cover's preview does.
 */
export interface FolderCover {
  id: string;
  kind: 'image' | 'video';
  /** What the cache names its thumbnail by, as in `PhotoMetadata`. */
  metadata: Pick<PhotoMetadata, 'size' | 'modifiedMs' | 'inode'>;
  /** Names its edits, which its thumbnail shows; `null` or left out without any. */
  adjustmentsHash?: string | null;
}
