import { Badge, cn } from '@prism/design-system';
import type { HostDiskEntry } from '@prism/sync';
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

/** The ID of a row, by which the path field tells screen readers which one is highlighted. */
export function folderRowId(listId: string, index: number): string {
  return `${listId}-${index}`;
}

/**
 * The folders to choose from; a click opens one. Focus stays in the path field above, whose
 * arrow keys move the highlight.
 */
export function FolderList({
  areDrives,
  folders,
  highlightedIndex,
  id,
  onOpenFolder,
  ref,
}: {
  /** Whether these are the computer's drives rather than folders in one. */
  areDrives: boolean;
  folders: readonly HostDiskEntry[];
  /** The row that Enter opens, or `null` for none. */
  highlightedIndex: number | null;
  id: string;
  onOpenFolder: (folderPath: string) => void;
  ref: Ref<FolderListHandle>;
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
  const Icon = areDrives ? HardDrive : Folder;

  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
      <div
        id={id}
        role="listbox"
        aria-label={areDrives ? 'Drives' : 'Folders'}
        className="relative"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {virtualizer.getVirtualItems().map((row) => {
          const folder = folders[row.index];
          return (
            folder && (
              // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- The path field, which has the focus, takes the keys.
              <div
                key={folder.path}
                id={folderRowId(id, row.index)}
                role="option"
                tabIndex={-1}
                aria-selected={row.index === highlightedIndex}
                aria-disabled={!folder.readable}
                aria-setsize={folders.length}
                aria-posinset={row.index + 1}
                onMouseDown={(event) => {
                  // Keeps the focus in the path field.
                  event.preventDefault();
                }}
                onClick={() => {
                  if (folder.readable) {
                    onOpenFolder(folder.path);
                  }
                }}
                className={cn(
                  'group border-separator aria-selected:bg-fill-focused absolute inset-x-0 top-0 flex items-center gap-2.5 border-b px-3 text-base',
                  folder.readable ? 'hover:bg-fill cursor-pointer' : 'opacity-40',
                )}
                style={{ height: row.size, transform: `translateY(${row.start}px)` }}
              >
                <Icon size={15} className="text-accent" />
                <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                {folder.readable ? (
                  <ChevronRight
                    size={13}
                    className="text-label-tertiary invisible group-hover:visible group-aria-selected:visible"
                  />
                ) : (
                  <Badge>No access</Badge>
                )}
              </div>
            )
          );
        })}
      </div>
    </div>
  );
}
