/** What the sidebar's tree reads again after a write. */
export interface TreeChanges {
  /** Folders whose subfolders the write added or removed. */
  folders: string[];
  /** Folders whose tiles the write changed or marked read. */
  tiles: string[];
}

/** A photo whose details another connection handed over, which a write adopted. */
export interface AdoptedPhoto {
  id: string;
  /**
   * The key its handed-over thumbnail is kept under until it is kept again under the key the
   * file has here, or `null` if none came with it.
   */
  thumbnailKey: string | null;
}

/** What a write found out about photos' details. */
export interface PhotoChanges {
  /** Photos whose details the write adopted from a hand-over. */
  adopted: AdoptedPhoto[];
  /** The keys of handed-over thumbnails whose files the write didn't adopt; see `AdoptedFiles`. */
  leftThumbnails: string[];
  /**
   * Photos whose details the write left out, because their files changed after they were read
   * or found unreadable.
   */
  changedSinceRead: number[];
  /** Photos listed with no details read yet. */
  newlyUnread: number[];
  /**
   * IDs of photos with no details the catalog could reuse, so the details reader reads their files.
   */
  toRead: string[];
}

/** What a write changed, for the writer to report. */
export interface WriteResult extends TreeChanges, PhotoChanges {
  /** Whether the write changed any row a view may show. */
  changed: boolean;
  /** Whether all it wrote was photos' details, which most views' orders never read. */
  onlyDetails: boolean;
  /** Whether it changed what the tree listing shows, so the stored listing was deleted. */
  treeChanged: boolean;
}
