import { SearchAndFilters } from '#components/gallery/search-and-filters';
import { useGalleryNavigation } from '#components/gallery/use-gallery-navigation';
import { AddPhotosButton } from '#components/outbox/add-photos-button';
import { PinFolderButton } from '#components/pinned-originals/pin-folder-button';
import { TrashButton } from '#components/trash/trash-button';
import type { ViewMode } from '#data/entries';
import { filtersAnything } from '#data/filters';
import { isHostLibrary, isReadOnlyLibrary, readOnlyReason } from '#data/hosts/host-media-urls';
import { SITE_COUNT_LABELS } from '#data/site-counts';
import type { FolderTrail } from '#data/tree/trails';
import type { GalleryView } from '#data/views/gallery-view';
import { useLibrary } from '#hooks/use-library';
import { useViewParams } from '#hooks/use-view-params';
import { useShortcut } from '#keyboard/shortcuts';
import {
  Badge,
  Breadcrumbs,
  IconButton,
  SegmentedControl,
  Select,
  ToolbarGroup,
  Toolbar as WindowToolbar,
} from '@prism/design-system';
import { LIBRARY_FOLDER_ID, SORT_ORDERS, type SortOrder } from '@prism/shared';
import {
  ArrowDownAZ,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpAZ,
  BookOpen,
  Folder,
  FolderTree,
  GalleryHorizontalEnd,
  Grid2X2,
  RefreshCw,
} from 'lucide-react';

const SORT_LABELS: Record<SortOrder, string> = {
  ...SITE_COUNT_LABELS,
  created: 'Created',
  modified: 'Modified',
  name: 'Name',
  size: 'Size',
  taken: 'Date Taken',
};

/**
 * The view's toolbar: history, where the folder is, how it sorts, search and filters, the view,
 * and whether it takes in the folder's subfolders. It reads and changes the view through the
 * URL; filters offer what the worker's `view` holds, `null` while it loads. `refreshes` counts
 * refreshes, and each one spins the refresh icon once.
 */
export function Toolbar({
  trail,
  mode,
  view: gallery,
  refreshes,
  onRefresh,
}: {
  trail: FolderTrail;
  mode: ViewMode;
  view: GalleryView | null;
  refreshes: number;
  /** Missing while the view loads, which leaves nothing to refresh yet. */
  onRefresh?: () => void;
}) {
  const library = useLibrary();
  const readOnly = isReadOnlyLibrary(library.root);
  const shortcut = useShortcut();
  const navigation = useGalleryNavigation(mode, trail);
  const view = useViewParams();
  return (
    <WindowToolbar>
      <ToolbarGroup>
        <IconButton
          label="Go back"
          shortcut={shortcut('back')}
          disabled={!navigation.back}
          onClick={() => navigation.back?.()}
        >
          <ArrowLeft />
        </IconButton>
        <IconButton
          label="Go forward"
          shortcut={shortcut('forward')}
          disabled={!navigation.forward}
          onClick={() => navigation.forward?.()}
        >
          <ArrowRight />
        </IconButton>
        <IconButton
          label="Go up"
          shortcut={shortcut('up')}
          disabled={!navigation.up}
          onClick={() => navigation.up?.()}
        >
          <ArrowUp />
        </IconButton>
      </ToolbarGroup>
      <Breadcrumbs
        label="Folder path"
        items={trail.map((folder) => ({ key: folder.id, label: folder.name }))}
        onSelect={(index) => {
          const folder = trail[index];
          if (folder) {
            navigation.open(folder.id);
          }
        }}
      />
      {readOnly && (
        <span title={readOnlyReason(library.root)} className="shrink-0">
          <Badge>Read-only</Badge>
        </span>
      )}
      <ToolbarGroup>
        <Select
          label="Sort by"
          value={view.sort}
          onChange={(sort) => view.setSort(sort)}
          options={SORT_ORDERS.map((order) => ({ label: SORT_LABELS[order], value: order }))}
        />
        <IconButton
          label={view.descending ? 'Sort ascending' : 'Sort descending'}
          onClick={() => view.toggleOrder()}
        >
          {view.descending ? <ArrowUpAZ /> : <ArrowDownAZ />}
        </IconButton>
        <IconButton
          label="Refresh folder"
          shortcut={shortcut('refresh')}
          disabled={!onRefresh}
          onClick={onRefresh}
        >
          {/* A new key restarts the animation for every refresh. */}
          <RefreshCw
            key={refreshes}

            className={refreshes > 0 ? 'animate-spin-once' : undefined}
          />
        </IconButton>
      </ToolbarGroup>
      {/* Gives way once the path has no room left, so the buttons after it stay in the toolbar. */}
      <div className="w-48 min-w-20 @3xl:w-72">
        <SearchAndFilters gallery={gallery} />
      </div>
      {isHostLibrary(library.root) && !readOnly && (
        <AddPhotosButton folderId={trail.at(-1)?.id ?? LIBRARY_FOLDER_ID} />
      )}
      {/* Even a read-only library keeps copies: they are only read. */}
      {isHostLibrary(library.root) && (
        <PinFolderButton folderId={trail.at(-1)?.id ?? LIBRARY_FOLDER_ID} />
      )}
      {/* Only what a search or filter found: with nothing filtering, it would be everything. */}
      {(filtersAnything(view.filter) || view.search.trim() !== '') && (
        <TrashButton onClick={() => view.openTrash()} />
      )}
      <SegmentedControl
        label="Gallery view"
        value={mode}
        onChange={(next) => navigation.switchView(next)}
        segments={[
          {
            icon: <Grid2X2 />,
            label: 'Grid view',
            shortcut: shortcut('toggleView'),
            value: 'grid',
          },
          {
            icon: <GalleryHorizontalEnd />,
            label: 'Filmstrip view',
            shortcut: shortcut('toggleView'),
            value: 'filmstrip',
          },
          {
            icon: <BookOpen />,
            label: 'Reader view',
            shortcut: shortcut('toggleView'),
            value: 'reader',
          },
        ]}
      />
      <SegmentedControl
        label="Subfolders"
        value={view.depth}
        onChange={(depth) => view.setDepth(depth)}
        segments={[
          {
            icon: <Folder />,
            label: 'This folder only',
            shortcut: shortcut('toggleDepth'),
            title: 'This folder only: what is in it, not in its subfolders',
            value: 'direct',
          },
          {
            icon: <FolderTree />,
            label: 'Include subfolders',
            shortcut: shortcut('toggleDepth'),
            title: 'Include subfolders: every photo and video inside, however deep',
            value: 'deep',
          },
        ]}
      />
    </WindowToolbar>
  );
}
