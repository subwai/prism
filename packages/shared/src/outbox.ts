/** What adding files to a host library did: how many went into the outbox, and what it left out. */
export interface AddFilesResult {
  added: number;
  /** The names of files that aren't photos or videos, which Prism doesn't add. */
  skipped: string[];
}

/**
 * One of this Mac's edits that the primary host set aside rather than applied, such as a rating
 * of a photo changed outside Prism since. It shows until the user dismisses it.
 */
export interface SetAsideEdit {
  opId: string;
  /** What the edit did, as its note's kind, such as `rate-file`, `trash` or `add-file`. */
  editKind: string;
  /** The file or folder it edits, or for an added photo the path it was to have. */
  path: string;
  /** Why, as one of the host's reasons, such as `changed-outside` or `missing`. */
  reason: string;
  /** Why, in the host's words. */
  detail: string;
  /** When this Mac heard of it. */
  setAsideMs: number;
}

/**
 * What the window can ask of a library on a host about its outbox: the edits and added photos
 * that wait to reach the primary host. A library opened from a folder has no outbox, so it has
 * nothing set aside and takes no added photos.
 */
export interface OutboxAPI {
  /**
   * Asks which photos and videos to add to the folder `folderId`, in the main process's open
   * dialog, and adds them; `null` if the person picked none.
   */
  addPhotos: (folderId: string) => Promise<AddFilesResult | null>;
  /** The edits the primary host set aside that the user hasn't dismissed, oldest first. */
  setAsideEdits: () => Promise<SetAsideEdit[]>;
  /** Forgets the set-aside edits `opIds`, once the user has read them. */
  dismissSetAsideEdits: (opIds: string[]) => Promise<void>;
}
