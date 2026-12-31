import type { PhotoEntry } from '@prism/shared';

// The keys name a photo's edits too, so it is read again once they change.
export function originalKey(entry: PhotoEntry) {
  return ['original', entry.id, entry.adjustmentsHash ?? null] as const;
}

export function previewKey(entry: PhotoEntry) {
  return ['preview', entry.id, entry.adjustmentsHash ?? null] as const;
}

/**
 * What shows while the original or preview of `entry` loads: the one from before its edits changed,
 * if that is what showed, rather than nothing.
 */
export function beforeItsEditsChanged(entry: PhotoEntry) {
  return (
    previous: string | null | undefined,
    query: { queryKey: readonly unknown[] } | undefined,
  ) => (query?.queryKey[1] === entry.id ? (previous ?? undefined) : undefined);
}
