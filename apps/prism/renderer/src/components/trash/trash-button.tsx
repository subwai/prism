import { isReadOnlyLibrary } from '#data/hosts/host-media-urls';
import { defaultTrashLocation, trashButtonLabel } from '#data/trash/location-labels';
import { trashLocationQuery } from '#data/trash/prism-trash';
import { useLibrary } from '#hooks/use-library';
import { IconButton } from '@prism/design-system';
import { useQuery } from '@tanstack/react-query';
import { Trash2, TriangleAlert } from 'lucide-react';

/**
 * The toolbar's button to move a view's matches to the Trash, which names where they go. Where
 * they would be deleted for good, its icon carries a warning. Disabled on read-only libraries.
 */
export function TrashButton({ onClick }: { onClick: () => void }) {
  const library = useLibrary();
  const readOnly = isReadOnlyLibrary(library.root);
  const { data: trashLocation = defaultTrashLocation(library.root.location) } = useQuery({
    ...trashLocationQuery(library),
    enabled: !readOnly,
  });
  return (
    <IconButton
      label={
        readOnly ? 'Move to Trash unavailable (read-only library)' : trashButtonLabel(trashLocation)
      }
      disabled={readOnly}
      onClick={onClick}
    >
      {!readOnly && trashLocation.destination === 'delete' ? (
        <span className="relative">
          <Trash2 />
          <TriangleAlert
            aria-hidden
            className="text-danger fill-surface absolute -right-1.5 -bottom-1 size-2.5!"
          />
        </span>
      ) : (
        <Trash2 />
      )}
    </IconButton>
  );
}
