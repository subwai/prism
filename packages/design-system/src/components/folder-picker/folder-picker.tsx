import { Button, IconButton } from '#components/buttons/button';
import { Spinner } from '#components/feedback/spinner';
import { ChosenFolderTrail } from '#components/folder-picker/chosen-folder-trail';
import {
  FolderList,
  type FolderListHandle,
  folderRowId,
} from '#components/folder-picker/folder-list';
import {
  findChosenPath,
  type FolderListing,
  type FolderSource,
  loadFolderListing,
} from '#components/folder-picker/folder-listing';
import { findBestMatch, findMatchingFolders } from '#components/folder-picker/matching-folders';
import { NoFolders } from '#components/folder-picker/no-folders';
import { PickerCheckbox, type PickerChoice } from '#components/folder-picker/picker-checkbox';
import {
  folderAbove,
  pathToLookInside,
  splitTypedPath,
} from '#components/folder-picker/typed-path';
import { DialogFooter } from '#components/window/dialog';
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

/**
 * A path field over the folders in that path, the chosen folder below them, and the picker's
 * buttons. Typing narrows the folders to those that match, and opens the ones the path goes
 * through. The selected folder is the one used, or else the open one.
 *
 * The keys are its own rather than those of Base UI's autocomplete, which keeps a row
 * highlighted when a folder opens and has no way to clear it: Enter would then open the first
 * folder inside instead of using the one just opened.
 */
export function FolderPicker({
  checkbox,
  confirmLabel,
  isMac,
  location,
  source,
  onChoose,
  onClose,
  onLocationChange,
}: {
  checkbox?: PickerChoice;
  confirmLabel: string;
  isMac: boolean;
  location: PickerLocation;
  source: FolderSource;
  onChoose: (folderPath: string) => Promise<void>;
  onClose: () => void;
  onLocationChange: (location: PickerLocation) => void;
}) {
  const listId = useId();
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<FolderListHandle>(null);
  // The folder selected with a click or the arrow keys, or `null` until one is.
  const [pickedPath, setPickedPath] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // The field follows the typing at once, while the last folders stay up until the next have
  // been read.
  const typed = splitTypedPath(location.typedPath);
  const shownLocation = useDeferredValue(location);
  const isLoading = shownLocation !== location;
  const shownName = splitTypedPath(shownLocation.typedPath).name;
  const listing = use(shownLocation.listing);
  const matches =
    listing.kind === 'loaded' ? findMatchingFolders(listing.contents.entries, shownName) : [];
  const picked = matches.find((folder) => folder.path === pickedPath) ?? null;
  // Typing a name selects a folder too: the one it most likely means.
  const selected = picked ?? (shownName === '' ? null : findBestMatch(matches, shownName));
  const selectedIndex = selected && matches.indexOf(selected);
  const currentPath = listing.kind === 'loaded' ? listing.contents.currentPath : null;
  const chosenPath = findChosenPath({ currentPath, selected, typedName: shownName });

  const changePath = (typedPath: string): void => {
    const { folder } = splitTypedPath(typedPath);
    setSaveError(null);
    setPickedPath(null);
    onLocationChange({
      listing: folder === typed.folder ? location.listing : loadFolderListing(source, folder),
      typedPath,
    });
  };

  const selectFolder = (folderPath: string): void => {
    setSaveError(null);
    setPickedPath(folderPath);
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
    if (typed.folder === null) {
      return;
    }
    // The host knows best what is above: one that shares only some folders, as in Docker, goes
    // from those straight to the list of them. Until it has answered, the path itself tells.
    const isListed = listing.kind === 'loaded' && shownLocation.listing === location.listing;
    openFolder(isListed ? listing.contents.parentPath : folderAbove(typed.folder));
  };

  /** Reads the folder again after it failed, such as once the host is back. */
  const retry = (): void => {
    onLocationChange({ ...location, listing: loadFolderListing(source, typed.folder) });
    field.current?.focus();
  };

  /**
   * Opens the best match for the name typed, waiting for its folders if they are still being
   * read, as when a whole path is pasted. Does nothing if more is typed meanwhile.
   */
  const openTypedFolder = async (): Promise<void> => {
    const loaded = await location.listing;
    if (loaded.kind === 'failed') {
      return;
    }
    const match = findBestMatch(
      findMatchingFolders(loaded.contents.entries, typed.name),
      typed.name,
    );
    if (match?.readable && field.current?.value === location.typedPath) {
      openFolder(match.path);
    }
  };

  const moveSelection = (step: -1 | 1): void => {
    // From no row, down goes to the first and up to the last.
    const from = selectedIndex ?? (step === 1 ? -1 : matches.length);
    const nextIndex = (from + step + matches.length) % matches.length;
    const next = matches[nextIndex];
    if (next) {
      selectFolder(next.path);
      list.current?.scrollToRow(nextIndex);
    }
  };

  const handleFieldKeys = (event: KeyboardEvent): void => {
    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault();
        moveSelection(1);
        break;
      }
      case 'ArrowUp': {
        event.preventDefault();
        if (isMac ? event.metaKey : event.altKey) {
          openFolderAbove();
        } else {
          moveSelection(-1);
        }
        break;
      }
      case 'Enter': {
        if (picked) {
          event.preventDefault();
          if (picked.readable) {
            openFolder(picked.path);
          }
        } else if (typed.name !== '') {
          event.preventDefault();
          openTypedFolder().catch(() => null);
        }
        // Otherwise the form takes it, and uses the folder the picker is in.
        break;
      }
      // No default
    }
  };

  const applyChosenFolder = async (folderPath: string): Promise<void> => {
    setIsSaving(true);
    setSaveError(null);
    try {
      await onChoose(folderPath);
    } catch (error) {
      setSaveError(source.describeError(error));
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
          applyChosenFolder(chosenPath).catch(() => null);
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
              selectedIndex === null ? undefined : folderRowId(listId, selectedIndex)
            }
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- The dialog opens to type in it.
            autoFocus
            autoComplete="off"
            spellCheck={false}
            placeholder="Type a name, or paste a path"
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
          <NoFolders listing={listing} typedName={shownName} onRetry={retry} />
        ) : (
          <FolderList
            // Each folder's list starts at its top.
            key={currentPath}
            ref={list}
            id={listId}
            folders={matches}
            selectedIndex={selectedIndex}
            onOpenFolder={openFolder}
            onSelectFolder={selectFolder}
          />
        )}
        <ChosenFolderTrail folderPath={selected?.path ?? currentPath} onOpenFolder={openFolder} />
      </div>

      {checkbox && <PickerCheckbox choice={checkbox} disabled={isSaving} />}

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
          {isSaving && <Spinner size={13} />}
          {confirmLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}
