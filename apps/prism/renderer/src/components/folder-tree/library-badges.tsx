import { isHostLibrary } from '#data/hosts/host-media-urls';
import { useReadOnlyReason } from '#hooks/use-read-only-reason';
import { Badge } from '@prism/design-system';
import type { PhotoRoot } from '@prism/shared';

const LOCATION_LABELS = { local: 'Local', network: 'Network' } as const;

/**
 * Says where the open library is and, when it takes no edits, that it is read-only. Both hold for
 * the whole library, so they show once, in the sidebar, and not again above each folder.
 */
export function LibraryBadges({ root }: { root: PhotoRoot }) {
  const readOnlyReason = useReadOnlyReason();
  return (
    <span className="flex items-center gap-1">
      {readOnlyReason && (
        <span title={readOnlyReason}>
          <Badge>Read-only</Badge>
        </span>
      )}
      <Badge>{isHostLibrary(root) ? 'Host' : LOCATION_LABELS[root.location]}</Badge>
    </span>
  );
}
