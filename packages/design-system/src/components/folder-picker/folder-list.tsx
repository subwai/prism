import { cn } from '#cn';
import { Badge } from '#components/feedback/badge';
import type { PickableFolder } from '#components/folder-picker/folder-listing';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronRight, Folder, HardDrive } from 'lucide-react';
import { type Ref, useImperativeHandle, useRef } from 'react';

// A virtualizer, here TanStack Virtual's, mounts only the rows near the screen, so a folder of
// thousands stays light.

const ROW_HEIGHT = 33;

/** What the path field can ask of the list below it. */
export interface FolderListHandle {
  scrollToRow: (index: number) => void;
}

/** The ID of a row, by which the path field tells screen readers which one is selected. */
export function folderRowId(listId: string, index: number): string {
  return `${listId}-${index}`;
}

/**
 * The folders to choose from. A click selects one; a double click, or a click on its arrow,
 * opens it. Focus stays in the path field above, whose arrow keys move the selection.
 */
export function FolderList({
  folders,
  id,
  onOpenFolder,
  onSelectFolder,
  ref,
  selectedIndex,
}: {
  folders: readonly PickableFolder[];
  id: string;
  onOpenFolder: (folderPath: string) => void;
  onSelectFolder: (folderPath: string) => void;
  ref: Ref<FolderListHandle>;
  /** The selected row, or `null` for none. */
  selectedIndex: number | null;
}) {
  // TanStack Virtual's virtualizer changes in place, so React Compiler would keep showing the
  // rows it first rendered.
  'use no memo';
  const scroller = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: folders.length,
    estimateSize: () => ROW_HEIGHT,
    getScrollElement: () => scroller.current,
    overscan: 8,
  });
  useImperativeHandle(ref, () => ({
    scrollToRow: (index) => {
      virtualizer.scrollToIndex(index);
    },
  }));

  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
      <div
        id={id}
        role="listbox"
        aria-label="Folders"
        className="relative"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {virtualizer.getVirtualItems().map((row) => {
          const folder = folders[row.index];
          const Icon = folder?.isDrive ? HardDrive : Folder;
          return (
            folder && (
              // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- The path field, which has the focus, takes the keys.
              <div
                key={folder.path}
                id={folderRowId(id, row.index)}
                role="option"
                tabIndex={-1}
                aria-selected={row.index === selectedIndex}
                aria-disabled={!folder.readable}
                aria-setsize={folders.length}
                aria-posinset={row.index + 1}
                onMouseDown={(event) => {
                  // Keeps the focus in the path field.
                  event.preventDefault();
                }}
                onClick={() => {
                  if (folder.readable) {
                    onSelectFolder(folder.path);
                  }
                }}
                onDoubleClick={() => {
                  if (folder.readable) {
                    onOpenFolder(folder.path);
                  }
                }}
                className={cn(
                  'border-separator aria-selected:bg-fill-focused absolute inset-x-0 top-0 flex items-center gap-2.5 border-b pr-1.5 pl-3 text-base',
                  folder.readable ? 'hover:bg-fill' : 'opacity-40',
                )}
                style={{ height: row.size, transform: `translateY(${row.start}px)` }}
              >
                <Icon size={15} className="text-accent" />
                <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                {!folder.readable && <Badge>No access</Badge>}
                {folder.readable && folder.hasSubfolders && (
                  <button
                    type="button"
                    // Only for the mouse: Enter in the path field does the same.
                    aria-hidden
                    tabIndex={-1}
                    title={`Open “${folder.name}”`}
                    onClick={(event) => {
                      event.stopPropagation();
                      // A double click opens this folder only, not also the one that then
                      // takes its place under the pointer.
                      if (event.detail <= 1) {
                        onOpenFolder(folder.path);
                      }
                    }}
                    className="rounded-control text-label-tertiary hover:bg-fill-strong hover:text-label flex h-6 w-8 items-center justify-center"
                  >
                    <ChevronRight size={14} />
                  </button>
                )}
              </div>
            )
          );
        })}
      </div>
    </div>
  );
}
