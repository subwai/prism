/** A folder or disk to choose from. */
export interface PickableFolder {
  name: string;
  /** Whether it is a whole disk rather than a folder on one. */
  isDrive?: boolean;
  /** Whether there are folders in it to go on to. */
  hasSubfolders: boolean;
  /** Its full path, as the computer it is on writes it. */
  path: string;
  /** Whether it can be opened. One that can't is still listed, so it isn't missed. */
  readable: boolean;
}

/** What is in a folder, as the computer it is on tells it. */
export interface FolderContents {
  /** The listed folder, or `null` for the places to start from, such as the disks. */
  currentPath: string | null;
  /** The folder above it, or `null` if that is the places to start from. */
  parentPath: string | null;
  entries: readonly PickableFolder[];
}

/** What the picker asks of the app: where folders come from, and how to word what goes wrong. */
export interface FolderSource {
  /** Reads a folder's subfolders, or the places to start from for `null`. Rejects if they can't be read. */
  browseFolders: (folderPath: string | null) => Promise<FolderContents>;
  /** Says in plain words why reading a folder or using the chosen one failed. */
  describeError: (error: unknown) => string;
}

/** The subfolders of a folder, or why they can't be shown. */
export type FolderListing =
  | { kind: 'loaded'; contents: FolderContents }
  | { kind: 'failed'; reason: string };

/** Asks for a folder's subfolders. It never rejects: a failure is a listing too. */
export function loadFolderListing(
  { browseFolders, describeError }: FolderSource,
  folder: string | null,
): Promise<FolderListing> {
  return browseFolders(folder).then(
    (contents): FolderListing => ({ contents, kind: 'loaded' }),
    (error: unknown): FolderListing => ({ kind: 'failed', reason: describeError(error) }),
  );
}

/** The folder to use: the selected one, or else the open one. `null` if there is none to use. */
export function findChosenPath({
  currentPath,
  selected,
  typedName,
}: {
  currentPath: string | null;
  selected: PickableFolder | null;
  typedName: string;
}): string | null {
  if (selected) {
    return selected.readable ? selected.path : null;
  }
  // A name that matches nothing doesn't mean the folder it was typed in.
  return typedName === '' ? currentPath : null;
}
