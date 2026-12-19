import {
  Badge,
  Button,
  Dialog,
  DialogFooter,
  DialogTitle,
  EmptyState,
  Spinner,
} from '@prism/design-system';
import type { HostTrayAPI } from '@prism/host-tray-shared';
import { errorMessage } from '@prism/shared';
import type { HostFolderBrowseResponse } from '@prism/sync';
import { ArrowUp, Folder, HardDrive } from 'lucide-react';
import { useId, useState } from 'react';

interface FolderPickerDialogProps {
  api: HostTrayAPI;
  initialBrowse: HostFolderBrowseResponse | null;
  initialError: string | null;
  onClose: () => void;
  onSelected: (libraryRootPath: string) => void;
}

/**
 * Modal `<dialog>` for browsing the host machine's drives and folders via `/control/folders/browse`
 * and saving the chosen library root via `/control/library/root`.
 */
export function FolderPickerDialog({
  api,
  initialBrowse,
  initialError,
  onClose,
  onSelected,
}: FolderPickerDialogProps) {
  const titleId = useId();
  const [listing, setListing] = useState<HostFolderBrowseResponse | null>(initialBrowse);
  const [error, setError] = useState<string | null>(initialError);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const navigate = async (targetPath: string | null): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const next = await api.browseFolders(targetPath);
      setListing(next);
    } catch (browseError) {
      setError(errorMessage(browseError));
    } finally {
      setLoading(false);
    }
  };

  const confirmSelection = async (): Promise<void> => {
    const chosenPath = listing?.currentPath;
    if (!chosenPath) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await api.setLibraryRoot(chosenPath);
      onSelected(result.libraryRootPath ?? chosenPath);
      onClose();
    } catch (saveError) {
      setError(errorMessage(saveError));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog labelledBy={titleId} onClose={onClose} size="medium">
      <div className="flex h-full flex-col gap-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <DialogTitle id={titleId}>Choose Library Folder</DialogTitle>
          <Button
            disabled={loading || listing?.currentPath === null}
            onClick={() => {
              navigate(listing?.parentPath ?? null).catch(() => null);
            }}
          >
            <ArrowUp />
            Up
          </Button>
        </div>

        <div className="rounded-field bg-fill border-separator flex items-center gap-2 border px-3 py-1.5 text-sm">
          <HardDrive size={14} className="text-label-tertiary" />
          <span className="text-label min-w-0 flex-1 truncate select-text">
            {listing?.currentPath ?? 'Drives & mount points'}
          </span>
          {loading && <Spinner size={13} />}
        </div>

        {error && (
          <p role="alert" className="rounded-field bg-danger-fill text-danger px-3 py-2 text-sm">
            {error}
          </p>
        )}

        <div className="border-separator bg-content rounded-card min-h-0 flex-1 overflow-y-auto border">
          {!listing || listing.entries.length === 0 ? (
            <div className="flex h-full items-center justify-center p-6">
              <EmptyState
                title="No subfolders here"
                description="Choose this folder or move up to pick another."
              />
            </div>
          ) : (
            <ul className="divide-separator divide-y">
              {listing.entries.map((entry) => (
                <li key={entry.path}>
                  <button
                    type="button"
                    disabled={!entry.readable || loading}
                    onClick={() => {
                      navigate(entry.path).catch(() => null);
                    }}
                    className="hover:bg-fill flex w-full items-center gap-2.5 px-3 py-2 text-left text-base disabled:opacity-40"
                  >
                    <Folder size={15} className="text-accent" />
                    <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                    {!entry.readable && <Badge>Unreadable</Badge>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <DialogFooter>
          <Button disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!listing?.currentPath || loading || saving}
            onClick={() => {
              confirmSelection().catch(() => null);
            }}
          >
            {saving ? 'Saving…' : 'Use This Folder'}
          </Button>
        </DialogFooter>
      </div>
    </Dialog>
  );
}
