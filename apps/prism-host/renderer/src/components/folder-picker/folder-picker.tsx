import {
  FolderList,
  type FolderListHandle,
  folderRowId,
} from '#components/folder-picker/folder-list';
import {
  findTypedFolder,
  type FolderListing,
  loadFolderListing,
} from '#components/folder-picker/folder-listing';
import { findMatchingFolders } from '#components/folder-picker/matching-folders';
import {
  folderAbove,
  pathToLookInside,
  splitTypedPath,
} from '#components/folder-picker/typed-path';
import { hostErrorMessage } from '#host-error-message';
import { Button, DialogFooter, EmptyState, IconButton, Spinner } from '@prism/design-system';
import type { HostAppAPI } from '@prism/host-ipc';
import { ArrowUp } from 'lucide-react';
import { type KeyboardEvent, use, useDeferredValue, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

/** Where the picker is. */
export interface PickerLocation {
  /** The path in the picker's field: a folder, and maybe the start of a name in it. */
  typedPath: string;
  /** The folders in the folder of that path. */
  listing: Promise<FolderListing>;
}

/** Says why there are no folders to list. */
function NoFolders({ listing, typedName }: { listing: FolderListing; typedName: string }) {
  if (listing.kind === 'failed') {
    return <EmptyState title="Can’t open this folder" description={listing.reason} />;
  }
  if (typedName !== '') {
    return <EmptyState description={`No folder here matches “${typedName}”.`} />;
  }
  if (listing.folderPath === null) {
    return <EmptyState description="The host found no drives." />;
  }
  return <EmptyState description="There are no folders inside this one." />;
}

/**
 * A path field over the folders in that path, and the picker's buttons. Typing narrows the
 * folders to those that match, and opens the ones the path goes through.
 *
 * The keys are its own rather than those of Base UI's autocomplete, which keeps a row
 * highlighted when a folder opens and has no way to clear it: Enter would then open the first
 * folder inside instead of using the one just opened.
 */
export function FolderPicker({
  api,
  location,
  onClose,
  onLocationChange,
  onSelected,
}: {
  api: HostAppAPI;
  location: PickerLocation;
  onClose: () => void;
  onLocationChange: (location: PickerLocation) => void;
  onSelected: () => void;
}) {
  const isMac = api.platform === 'darwin';
  const listId = useId();
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<FolderListHandle>(null);
  // The row the arrow keys moved to, or `null` until they are used on these folders.
  const [movedToIndex, setMovedToIndex] = useState<number | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // The field follows the typing at once, while the last folders stay up until the next have
  // been read.
  const typed = splitTypedPath(location.typedPath);
  const shownLocation = useDeferredValue(location);
  const isLoading = shownLocation !== location;
  const shownName = splitTypedPath(shownLocation.typedPath).name;
  const listing = use(shownLocation.listing);
  const matches = listing.kind === 'loaded' ? findMatchingFolders(listing.folders, shownName) : [];
  // Enter opens the first match of a name being typed.
  const highlightedIndex = movedToIndex ?? (shownName !== '' && matches.length > 0 ? 0 : null);
  const chosenPath = findTypedFolder(listing, shownName);

  const changePath = (typedPath: string): void => {
    const { folder } = splitTypedPath(typedPath);
    setSaveError(null);
    setMovedToIndex(null);
    onLocationChange({
      listing: folder === typed.folder ? location.listing : loadFolderListing(api, folder),
      typedPath,
    });
  };

  /** Goes to a folder picked with a click or a key, leaving the field ready to type on from it. */
  const openFolder = (folderPath: string | null): void => {
    // Drawn at once, so the field can then scroll to the end of its new path.
    flushSync(() => {
      changePath(pathToLookInside(folderPath ?? ''));
    });
    if (field.current) {
      field.current.focus();
      field.current.scrollLeft = field.current.scrollWidth;
    }
  };

  const openFolderAbove = (): void => {
    if (typed.folder !== null) {
      openFolder(folderAbove(typed.folder));
    }
  };

  /**
   * Opens the first match for the name typed, waiting for its folders if they are still being
   * read, as when a whole path is pasted. Does nothing if more is typed meanwhile.
   */
  const openFirstMatch = async (): Promise<void> => {
    const loaded = await location.listing;
    const [match] = loaded.kind === 'loaded' ? findMatchingFolders(loaded.folders, typed.name) : [];
    if (match?.readable && field.current?.value === location.typedPath) {
      openFolder(match.path);
    }
  };

  const moveHighlight = (step: -1 | 1): void => {
    if (matches.length === 0) {
      return;
    }
    // From no row, down goes to the first and up to the last.
    const from = highlightedIndex ?? (step === 1 ? -1 : matches.length);
    const next = (from + step + matches.length) % matches.length;
    setMovedToIndex(next);
    list.current?.scrollToRow(next);
  };

  const handleFieldKeys = (event: KeyboardEvent): void => {
    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault();
        moveHighlight(1);
        break;
      }
      case 'ArrowUp': {
        event.preventDefault();
        if (isMac ? event.metaKey : event.altKey) {
          openFolderAbove();
        } else {
          moveHighlight(-1);
        }
        break;
      }
      case 'Enter': {
        const movedTo = movedToIndex === null ? undefined : matches[movedToIndex];
        if (movedTo) {
          event.preventDefault();
          if (movedTo.readable) {
            openFolder(movedTo.path);
          }
        } else if (typed.name !== '') {
          event.preventDefault();
          openFirstMatch().catch(() => null);
        }
        // Otherwise the form takes it, and uses the folder the picker is in.
        break;
      }
      // No default
    }
  };

  const saveChosenFolder = async (folderPath: string): Promise<void> => {
    setIsSaving(true);
    setSaveError(null);
    try {
      await api.setLibraryRoot(folderPath);
      onSelected();
      onClose();
    } catch (error) {
      setSaveError(hostErrorMessage(error));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        if (chosenPath !== null) {
          saveChosenFolder(chosenPath).catch(() => null);
        }
      }}
    >
      <div className="flex items-center gap-1.5">
        <IconButton
          label="Go up a folder"
          shortcut={
            isMac ? { keys: 'Meta+ArrowUp', label: '⌘↑' } : { keys: 'Alt+ArrowUp', label: 'Alt+↑' }
          }
          disabled={typed.folder === null}
          onClick={openFolderAbove}
        >
          <ArrowUp />
        </IconButton>
        <div className="rounded-field bg-fill has-focus-visible:focus-ring flex h-7 min-w-0 flex-1 items-center gap-2 px-2.5">
          <input
            ref={field}
            type="text"
            role="combobox"
            aria-label="Folder path"
            aria-autocomplete="list"
            aria-expanded={matches.length > 0}
            aria-controls={listId}
            aria-activedescendant={
              highlightedIndex === null ? undefined : folderRowId(listId, highlightedIndex)
            }
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- The dialog opens to type in it.
            autoFocus
            autoComplete="off"
            spellCheck={false}
            placeholder="Choose a drive, or type a path"
            value={location.typedPath}
            onChange={(event) => {
              changePath(event.target.value);
            }}
            onKeyDown={handleFieldKeys}
            className="text-label placeholder:text-label-tertiary h-full min-w-0 flex-1 bg-transparent text-base focus-visible:outline-none"
          />
          {isLoading && (
            <span className="animate-fade-in-late">
              <Spinner size={13} label="Reading folders" />
            </span>
          )}
        </div>
      </div>

      <div className="border-separator bg-content rounded-card flex min-h-0 flex-1 flex-col overflow-hidden border">
        {matches.length === 0 ? (
          <NoFolders listing={listing} typedName={shownName} />
        ) : (
          <FolderList
            // Each folder's list starts at its top.
            key={listing.kind === 'loaded' ? listing.folderPath : null}
            ref={list}
            id={listId}
            areDrives={listing.kind === 'loaded' && listing.folderPath === null}
            folders={matches}
            highlightedIndex={highlightedIndex}
            onOpenFolder={openFolder}
          />
        )}
      </div>

      {saveError && (
        <p role="alert" className="rounded-field bg-danger-fill text-danger px-3 py-2 text-sm">
          {saveError}
        </p>
      )}

      <DialogFooter>
        <Button disabled={isSaving} onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          disabled={chosenPath === null || isLoading || isSaving}
        >
          {isSaving ? 'Saving…' : 'Use This Folder'}
        </Button>
      </DialogFooter>
    </form>
  );
}
