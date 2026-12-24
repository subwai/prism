import { isHostLibrary, isReadOnlyLibrary, readOnlyReason } from '#data/hosts/host-media-urls';
import { Badge } from '@prism/design-system';
import type { PhotoRoot } from '@prism/shared';

const LOCATION_LABELS = { local: 'Local', network: 'Network' } as const;

/**
 * Says where the open library is and, when it takes no edits, that it is read-only. Both hold for
 * the whole library, so they show once, in the sidebar, and not again above each folder.
 */
export function LibraryBadges({ root }: { root: PhotoRoot }) {
  return (
    <span className="flex items-center gap-1">
      {isReadOnlyLibrary(root) && (
        <span title={readOnlyReason(root)}>
          <Badge>Read-only</Badge>
        </span>
      )}
      <Badge>{isHostLibrary(root) ? 'Host' : LOCATION_LABELS[root.location]}</Badge>
    </span>
  );
}
