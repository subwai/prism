import { Thumbnail } from '#components/thumbnail';
import { FilteredValues } from '#components/trash/sheet/filtered-values';
import type { PlanState } from '#components/trash/sheet/plan-state';
import { SectionedList } from '#components/trash/sheet/sectioned-list';
import { SheetFooter } from '#components/trash/sheet/sheet-footer';
import { formatSize } from '#data/entries';
import { photoEntryOf } from '#data/trash/plan';
import type { GalleryView } from '#data/views/gallery-view';
import { LoadingState } from '@prism/design-system';
import type { PhotoFilter, TrashFile, TrashFileList } from '@prism/shared';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const ROW_HEIGHT = 44;

/** A line of the list: a section's heading, or an entry in it. */
type FileLine = { kind: 'heading'; label: string } | { kind: 'file'; file: TrashFile };

function linesOf({ trashed, moved }: TrashFileList): FileLine[] {
  const section = (label: string, files: TrashFile[]): FileLine[] =>
    files.length === 0
      ? []
      : [
          { kind: 'heading', label: `${label} · ${files.length.toLocaleString()}` },
          ...files.map((file): FileLine => ({ file, kind: 'file' })),
        ];
  return [...section('To the Trash', trashed), ...section('Moved out first', moved)];
}

/** What an entry is, or where it moves to, as its line says. */
function detailOf({ entry, owner, to }: TrashFile): string {
  if (to !== undefined) {
    return `Moves to ${to === '.' ? 'the top folder' : to}`;
  }
  if (owner !== undefined) {
    return `Sidecar of ${owner}`;
  }
  if (entry.kind === 'directory') {
    return 'Folder';
  }
  return entry.size === null ? '' : formatSize(entry.size);
}

function FileRow({ file, filter }: { file: TrashFile; filter: PhotoFilter }) {
  const { entry } = file;
  const folder = entry.parentId === '.' ? '' : `${entry.parentId}/`;
  return (
    <div className="border-separator flex h-full items-center gap-3 border-b px-5">
      <Thumbnail entry={photoEntryOf(entry)} size="icon" />
      <span className="min-w-0 truncate" title={entry.id}>
        <span className="text-label-secondary">{folder}</span>
        {entry.name}
      </span>
      <FilteredValues entry={entry} filter={filter} />
      <span className="flex-1" />
      <span className="text-label-secondary shrink-0 text-sm">{detailOf(file)}</span>
    </div>
  );
}

function FilesList({ files, filter }: { files: TrashFileList; filter: PhotoFilter }) {
  const lines = linesOf(files);
  if (lines.length === 0) {
    return (
      <p className="text-label-secondary flex-1 px-5 py-4 text-sm">
        Nothing goes to the Trash as decided.
      </p>
    );
  }
  return (
    <SectionedList
      lines={lines}
      rowHeight={ROW_HEIGHT}
      isHeading={(line) => line.kind === 'heading'}
      keyOf={(_line, index) => index}
      renderLine={(line) =>
        line.kind === 'heading' ? (
          <h3 className="bg-surface border-separator flex h-full items-center border-b px-5 text-sm font-semibold">
            {line.label}
          </h3>
        ) : (
          <FileRow file={line.file} filter={filter} />
        )
      }
    />
  );
}

/**
 * Every file and folder the plan moves, one by one at every depth, as it is decided now: what
 * goes to the Trash, folders before what they hold, then what moves out of them first.
 */
export function FilesView({
  view,
  version,
  plan,
  filter,
  folderName,
  confirm,
  onClose,
}: {
  view: GalleryView;
  version: number;
  plan: PlanState;
  /** The filter the plan is of, whose fields each entry shows its values of. */
  filter: PhotoFilter;
  folderName: string;
  /** Moves the plan to the Trash. */
  confirm: ReactNode;
  onClose: () => void;
}) {
  const { data } = useQuery(view.trashFilesQuery(version, plan.choices));
  if (!data) {
    return <LoadingState label="Listing what goes…" />;
  }
  const { trashed, moved } = data;
  return (
    <>
      <FilesList files={data} filter={filter} />
      <SheetFooter confirm={confirm} onClose={onClose}>
        <span className="text-label-secondary text-sm">
          {trashed.length.toLocaleString()} to the Trash
          {moved.length > 0 && ` · ${moved.length.toLocaleString()} moved out`} · everything else in
          “{folderName}” stays
        </span>
      </SheetFooter>
    </>
  );
}
