import type { Overlay, PendingEdits } from '#services/outbox/overlay';
import type { PhotoEntry, Rating } from '@prism/shared';

/** What an entry shows that pending notes can change: its name and its rating. */
interface Editable {
  id: string;
  name: string;
  rating?: Rating;
}

/**
 * `entries` as pending notes leave them: renamed and rated. A renamed entry keeps its ID until
 * the catalog catches up, so what the window asks of it by ID still finds it.
 */
export function withPendingEdits<Entry extends Editable>(
  edits: Map<string, PendingEdits>,
  entries: Entry[],
): Entry[] {
  if (edits.size === 0) {
    return entries;
  }
  return entries.map((entry) => {
    const found = edits.get(entry.id);
    if (!found) {
      return entry;
    }
    const edited = { ...entry };
    if (found.name !== undefined) {
      edited.name = found.name;
    }
    if (found.rating === null) {
      delete edited.rating;
    } else if (found.rating !== undefined) {
      edited.rating = found.rating;
    }
    return edited;
  });
}

/** Whether a pending note moves the entry at `id`, or a folder it is inside, to the Trash. */
function isInPendingTrash(overlay: Overlay, id: string, edits: Map<string, PendingEdits>): boolean {
  return [id, ...overlay.idsAbove(id)].some((each) => edits.get(each)?.isTrashed === true);
}

/**
 * The entry `found` as pending notes leave it, or as it will be once filed if the catalog has
 * none at `id`; `null` if there is neither, or if a pending note moves it to the Trash.
 */
export function entryWithPendingEdits(
  overlay: Overlay,
  id: string,
  found: PhotoEntry | null,
): PhotoEntry | null {
  if (!found) {
    return overlay.addAt(id);
  }
  const edits = overlay.editsAt([id, ...overlay.idsAbove(id)]);
  if (isInPendingTrash(overlay, id, edits)) {
    return null;
  }
  return withPendingEdits(edits, [found])[0] ?? null;
}

/**
 * The entries of a Trash plan inside `folderId` without those pending notes already move to the
 * Trash, renamed and rated as the notes leave them, so a plan never counts an entry twice.
 */
export function planEntriesWithPendingEdits<Entry extends Editable>(
  overlay: Overlay,
  folderId: string,
  entries: Entry[],
): Entry[] {
  const edits = overlay.editsAt([
    folderId,
    ...overlay.idsAbove(folderId),
    ...entries.map(({ id }) => id),
  ]);
  if (edits.size === 0) {
    return entries;
  }
  const kept = entries.filter(({ id }) => !isInPendingTrash(overlay, id, edits));
  return withPendingEdits(edits, kept);
}
