import { useIsLibraryCopy } from '#data/activity/activity-store';
import { useLibrary } from '#hooks/use-library';
import { LIBRARY_COPY_REASON } from '@prism/shared';

/**
 * Why the open library takes no edits, in words for the user, or `null` if it takes them. It is
 * read-only when a newer Prism wrote its catalog, when its host isn't the primary, or when the open
 * folder is only a copy, which can change while it is open.
 */
export function useReadOnlyReason(): string | null {
  const { root } = useLibrary();
  const isLibraryCopy = useIsLibraryCopy();
  return root.updateRequired ?? root.readOnlyReason ?? (isLibraryCopy ? LIBRARY_COPY_REASON : null);
}
