import type { PhotoEntry } from '@prism/shared';

// The keys name a photo's edits too, so it is read again once they change, and the photo without
// its edits is kept beside the edited one.
function editsShown(entry: PhotoEntry, isUnedited: boolean) {
  return isUnedited ? 'unedited' : (entry.adjustmentsHash ?? null);
}

export function originalKey(entry: PhotoEntry, isUnedited: boolean) {
  return ['original', entry.id, editsShown(entry, isUnedited)] as const;
}

export function previewKey(entry: PhotoEntry, isUnedited: boolean) {
  return ['preview', entry.id, editsShown(entry, isUnedited)] as const;
}

/**
 * What shows while the original or preview of `entry` loads: the one with the edits shown before,
 * if they changed or were just turned on or off, rather than nothing.
 */
export function withEditsShownBefore(entry: PhotoEntry) {
  return (
    previous: string | null | undefined,
    query: { queryKey: readonly unknown[] } | undefined,
  ) => (query?.queryKey[1] === entry.id ? (previous ?? undefined) : undefined);
}
