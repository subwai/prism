import { Button } from '#components/buttons/button';
import { EmptyState } from '#components/feedback/empty-state';
import type { FolderListing } from '#components/folder-picker/folder-listing';
import { RefreshCw } from 'lucide-react';

/** Says why there are no folders to list. */
export function NoFolders({
  listing,
  typedName,
  onRetry,
}: {
  listing: FolderListing;
  typedName: string;
  onRetry: () => void;
}) {
  if (listing.kind === 'failed') {
    return (
      <EmptyState
        title="Can’t open this folder"
        description={listing.reason}
        action={
          <Button onClick={onRetry}>
            <RefreshCw />
            Try Again
          </Button>
        }
      />
    );
  }
  if (typedName !== '') {
    return <EmptyState description={`No folder here matches “${typedName}”.`} />;
  }
  if (listing.contents.currentPath === null) {
    return <EmptyState description="No disks or folders were found." />;
  }
  return <EmptyState description="There are no folders inside this one." />;
}
