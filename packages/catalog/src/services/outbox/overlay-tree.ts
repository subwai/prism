import { nameKey } from '#repositories/queries/codes';
import type { Overlay, PendingEdits } from '#services/outbox/overlay';
import {
  type SerializedTreeListing,
  type TreeFolder,
  treeListingFromText,
  treeListingToText,
} from '@prism/shared';

// The tree shows folders only, so only notes that rename a folder or move one to the Trash
// change it. A folder inside one moved to the Trash goes with it: its parent's subfolders leave
// it out, so the tree never reaches it.

function byName(left: TreeFolder, right: TreeFolder) {
  const [leftKey, rightKey] = [nameKey(left[1]), nameKey(right[1])];
  if (leftKey === rightKey) {
    return 0;
  }
  return leftKey < rightKey ? -1 : 1;
}

/** `subfolders` as `edits` leave them, still sorted by name as the tree shows them. */
function editedSubfolders(subfolders: TreeFolder[], edits: Map<string, PendingEdits>) {
  const kept = subfolders.filter(([id]) => edits.get(id)?.isTrashed !== true);
  const renamed = kept.some(([id]) => edits.get(id)?.name !== undefined);
  if (!renamed) {
    return kept;
  }
  return kept
    .map(([id, name, tile]): TreeFolder => [id, edits.get(id)?.name ?? name, tile])
    .toSorted(byName);
}

function withFolderEdits(
  listing: SerializedTreeListing,
  edits: Map<string, PendingEdits>,
): SerializedTreeListing {
  const folders = listing.folders.map(([parentId, subfolders]): [string, TreeFolder[]] => [
    parentId,
    editedSubfolders(subfolders, edits),
  ]);
  return { ...listing, folders };
}

/** `listing` as the folders' pending notes leave it. */
export function overlayTreeListing(
  overlay: Overlay,
  listing: SerializedTreeListing,
): SerializedTreeListing {
  const edits = overlay.folderEdits();
  return edits.size === 0 ? listing : withFolderEdits(listing, edits);
}

/**
 * `text`, a listing as `treeListingToText` writes it, as the folders' pending notes leave it. With
 * none, it is `text` as it is, which costs nothing to send on, where reading and writing a whole
 * library's listing takes tens of milliseconds.
 */
export function overlayTreeText(overlay: Overlay, text: string): string {
  const edits = overlay.folderEdits();
  if (edits.size === 0) {
    return text;
  }
  return treeListingToText(withFolderEdits(treeListingFromText(text), edits));
}
