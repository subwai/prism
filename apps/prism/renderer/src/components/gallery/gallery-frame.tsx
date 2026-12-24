import { GalleryStatus } from '#components/gallery/gallery-status';
import { ScanProblems } from '#components/gallery/scan-problems';
import { Toolbar } from '#components/gallery/toolbar';
import { useGalleryNavigation } from '#components/gallery/use-gallery-navigation';
import { useHiddenActions } from '#components/hidden/hidden-provider';
import { HiddenUnlockedBanner } from '#components/hidden/hidden-unlocked-banner';
import { Preview } from '#components/preview/preview';
import { TrashSheet } from '#components/trash/sheet/trash-sheet';
import { useShareOffline } from '#data/activity/activity-store';
import { VIEW_MODES, type ViewMode } from '#data/entries';
import { filtersAnything } from '#data/filters';
import { isHostLibrary } from '#data/hosts/host-media-urls';
import { useLayoutPreference } from '#data/preferences/layout-preferences';
import type { GalleryData } from '#data/route-loaders';
import { folderAt, type FolderTrail } from '#data/tree/trails';
import { subfoldersIn } from '#data/tree/tree-state';
import { emptyViewMessage } from '#data/views/empty-view-message';
import { useKnownFolders, useLibrary, useShownTrail } from '#hooks/use-library';
import { useViewState } from '#hooks/use-view';
import { useViewParams } from '#hooks/use-view-params';
import { useGlobalCommands } from '#keyboard/commands';
import { Banner, Button, EmptyState } from '@prism/design-system';
import { needsDetails, type PhotoEntry } from '@prism/shared';
import { Image as ImageIcon, TriangleAlert } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useLocation, useNavigation, useSubmit } from 'react-router';

export type { GalleryData } from '#data/route-loaders';

/** What the view says when it has nothing to show; see `emptyViewMessage`. */
export function EmptyCollection({
  loading,
  mode,
  trail,
}: {
  loading: boolean;
  mode: ViewMode;
  /** The open folder's trail, from the library's folder down. */
  trail: FolderTrail;
}) {
  const { search, filter, depth, setDepth } = useViewParams();
  const library = useLibrary();
  const { tree } = useKnownFolders(library);
  const isOffline = useShareOffline();
  const folderId = trail.at(-1)?.id ?? library.root.id;
  // The library's own folder is in no folder, so the tree keeps its tile apart.
  const tile = folderId === library.root.id ? tree.root : folderAt(tree, folderId)?.summary;
  const { title, description, offersSubfolders } = emptyViewMessage({
    depth,
    hasSubfolders: subfoldersIn(tree, folderId).length > 0,
    isFiltered: filtersAnything(filter),
    isFolderRead: tile?.read ?? false,
    isHost: isHostLibrary(library.root),
    isLoading: loading,
    isOffline,
    isSearching: search !== '',
    mode,
  });
  return (
    <EmptyState
      icon={<ImageIcon size={30} strokeWidth={1} />}
      title={title}
      description={description}
      action={
        offersSubfolders && <Button onClick={() => setDepth('deep')}>Include Subfolders</Button>
      }
    />
  );
}

/**
 * What the grid, the filmstrip and the reader share around their own contents: the toolbar,
 * problems reading the folder, the status bar, in the grid the preview the URL names, and the
 * window's commands for moving around and refreshing. The filmstrip and the reader show photos
 * large already, so they have no preview.
 */
export function GalleryFrame({
  data,
  mode,
  selected,
  children,
}: {
  data: GalleryData;
  mode: ViewMode;
  selected: PhotoEntry | null;
  children: ReactNode;
}) {
  const library = useLibrary();
  const hidden = useHiddenActions();
  const state = useViewState(data.view);
  const submit = useSubmit();
  const location = useLocation();
  const pending = useNavigation().state !== 'idle';
  const trail = useShownTrail(data.trail);
  const navigation = useGalleryNavigation(mode, trail);
  const { trash, closeTrash, toggleDepth } = useViewParams();
  const thumbnailSize = useLayoutPreference('thumbnailSize');
  const pageWidth = useLayoutPreference('pageWidth');
  const [size, setSize] = mode === 'reader' ? pageWidth : thumbnailSize;
  const [refreshes, setRefreshes] = useState(0);
  const folder = trail.at(-1) ?? trail[0];
  function refresh() {
    setRefreshes((previous) => previous + 1);
    submit(
      { intent: 'refresh', returnTo: location.pathname + location.search },
      { action: '/library', method: 'post', replace: true, viewTransition: true },
    );
  }
  useGlobalCommands({
    back: navigation.back,
    forward: navigation.forward,
    refresh,
    toggleDepth,
    toggleFolderHidden() {
      if (folder && folder.id !== library.root.id) {
        hidden.toggleFolderHidden(folder);
      }
    },
    toggleView: () =>
      navigation.switchView(
        VIEW_MODES[(VIEW_MODES.indexOf(mode) + 1) % VIEW_MODES.length] ?? 'grid',
      ),
    up: navigation.up,
  });
  if (!folder) {
    return null;
  }
  return (
    <main
      // No dimming while the next folder loads: the current one stays until it is ready.
      className="bg-content-fade flex min-w-0 flex-1 flex-col aria-busy:cursor-progress"
      aria-busy={pending}
    >
      {/* The breadcrumbs show where this is; the heading lets screen readers jump to it. */}
      <h1 className="sr-only">{folder.name}</h1>
      <Toolbar
        trail={trail}
        mode={mode}
        view={data.view}
        refreshes={refreshes}
        onRefresh={refresh}
      />
      <HiddenUnlockedBanner />
      {library.root.updateRequired && (
        <Banner icon={<TriangleAlert size={14} aria-hidden />}>
          {library.root.updateRequired}
        </Banner>
      )}
      <ScanProblems
        scan={state}
        scanKey={data.view}
        errors={data.view.errorsQuery()}
        onRetry={refresh}
      />
      <div className="group-data-waited/gallery:animate-fade-in relative flex min-h-0 flex-1 flex-col">
        {children}
      </div>
      <GalleryStatus
        trail={trail}
        pending={pending}
        mode={mode}
        state={state}
        details={needsDetails(data.view.spec)}
        selected={selected}
        size={size}
        onSize={setSize}
      />
      {trash && <TrashSheet spec={data.view.spec} folderName={folder.name} onClose={closeTrash} />}
      {mode === 'grid' && (
        <Preview
          spec={data.view.spec}
          folderId={folder.id}
          onOpenFolder={(folderId) => navigation.open(folderId)}
        />
      )}
    </main>
  );
}
