import { useReportedReadOnlyReason } from '#data/activity/activity-store';
import { useLibrary } from '#hooks/use-library';

/**
 * Why the open library takes no edits, in words for the user, or `null` if it takes them. It is
 * read-only when a newer Prism wrote its catalog, when its host isn't the primary, or when the open
 * folder is only a copy. The last two can change while it is open.
 */
export function useReadOnlyReason(): string | null {
  const { root } = useLibrary();
  const reason = useReportedReadOnlyReason(root.readOnlyReason ?? null);
  return root.updateRequired ?? reason;
}
