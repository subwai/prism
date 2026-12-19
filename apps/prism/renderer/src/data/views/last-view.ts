import type { ViewMode } from '#data/entries';
import type { LibrarySession } from '#data/session/library-session';
import { sortOrder, viewDepth } from '#data/urls';
import { SORT_ORDERS, VIEW_MODES, type ViewPreferences } from '@prism/shared';

/** How folders are viewed until the user picks otherwise. */
const DEFAULT_VIEW: ViewPreferences = {
  depth: 'direct',
  descending: false,
  mode: 'grid',
  sort: 'name',
};

/**
 * Where versions before the main process kept them stored the view preferences in local storage.
 * They are moved to the main process once, the first time a library opens.
 */
const OLD_STORAGE_KEY = 'view-preferences';

/**
 * The view preferences last sent to the main process, as JSON, so it is sent only changes. The
 * gallery's loader remembers the view on every navigation.
 */
let sentView: string | null = null;

/** The folder each library last sent the main process, so it sends only changes. */
const rememberedFolders = new WeakMap<LibrarySession, string>();

/** A view the gallery shows, to remember. */
interface ShownView {
  library: LibrarySession;
  mode: ViewMode;
  /** The URL's search parameters, which say how deep the view looks and how it sorts. */
  params: URLSearchParams;
  directoryId: string;
}

/** Sends `view` to the main process, unless it was the last one sent. */
function sendView(library: LibrarySession, view: ViewPreferences) {
  const json = JSON.stringify(view);
  if (json === sentView) {
    return Promise.resolve();
  }
  sentView = json;
  // Losing it only opens the next folder in the view before.
  return library.api.rememberViewPreferences(view).catch(() => null);
}

/**
 * Remembers the view the gallery shows: its mode, depth and sort for whichever folder opens
 * next, and its folder for the next time its library opens. The main process keeps both, and a
 * quit waits for them to be written.
 */
export function rememberView({ library, mode, params, directoryId }: ShownView) {
  sendView(library, {
    depth: viewDepth(params),
    descending: params.get('order') === 'desc',
    mode,
    sort: sortOrder(params),
  });
  if (rememberedFolders.get(library) !== directoryId) {
    rememberedFolders.set(library, directoryId);
    // Losing it only opens the folder at its top.
    library.api.rememberCurrentFolder(library.root.session, directoryId).catch(() => null);
  }
}

/** The view preferences an earlier version kept in local storage, if it kept any. */
function oldStoredView(): ViewPreferences | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(OLD_STORAGE_KEY) ?? 'null');
    if (!saved || typeof saved !== 'object') {
      return null;
    }
    const { descending, mode, sort } = saved as Partial<Record<keyof ViewPreferences, unknown>>;
    // They had no depth, which starts direct.
    return {
      depth: DEFAULT_VIEW.depth,
      descending: typeof descending === 'boolean' ? descending : DEFAULT_VIEW.descending,
      mode: VIEW_MODES.find((known) => known === mode) ?? DEFAULT_VIEW.mode,
      sort: SORT_ORDERS.find((known) => known === sort) ?? DEFAULT_VIEW.sort,
    };
  } catch {
    return null;
  }
}

/**
 * How folders were last viewed. The main process keeps it; what an earlier version kept in local
 * storage moves there the first time, and leaves local storage once the main process has it.
 */
async function lastViewPreferences(library: LibrarySession): Promise<ViewPreferences> {
  const kept = await library.api.viewPreferences().catch(() => null);
  const old = oldStoredView();
  if (old) {
    if (!kept) {
      await sendView(library, old);
    }
    try {
      localStorage.removeItem(OLD_STORAGE_KEY);
    } catch {
      // Left there, it is only read again, and never wins over what the main process keeps.
    }
  }
  const view = kept ?? old ?? DEFAULT_VIEW;
  sentView = JSON.stringify(view);
  return view;
}

/**
 * Where `library` opens: in the mode, depth and sort folders were last viewed with, on the folder
 * last shown inside it. The gallery's loader falls back to the top if that folder has gone.
 */
export async function openingURL(library: LibrarySession) {
  const [{ depth, descending, mode, sort }, folder] = await Promise.all([
    lastViewPreferences(library),
    library.api.currentFolder().catch(() => null),
  ]);
  const params = new URLSearchParams();
  if (folder) {
    params.set('folder', folder);
  }
  if (depth === 'deep') {
    params.set('depth', depth);
  }
  if (sort !== 'name') {
    params.set('sort', sort);
  }
  if (descending) {
    params.set('order', 'desc');
  }
  return `/library/${mode}?${params}`;
}
