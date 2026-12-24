import { fakeApp, saveKeybindings } from '#components/__tests__/fake-app';
import { fakeFolder, PHOTOS } from '#components/__tests__/fake-folder';
import { fakeFrameTV } from '#components/__tests__/fake-frame-tv';
import { fakeHandOver } from '#components/__tests__/fake-hand-over';
import { fakeHidden } from '#components/__tests__/fake-hidden';
import { fakeHosts } from '#components/__tests__/fake-hosts';
import { fakeOutbox } from '#components/__tests__/fake-outbox';
import { fakePinnedOriginals } from '#components/__tests__/fake-pinned-originals';
import { EntryMenu } from '#components/entry-menu';
import { HiddenFoldersProvider } from '#components/hidden/hidden-provider';
import { fakeAPI, fakeTrashAPI } from '#data/__tests__/fixtures';
import { setViewerPreferences } from '#data/preferences/viewer-preferences';
import { sessionAction } from '#data/session/actions';
import { openLibrary, requireLibrary } from '#data/session/current-library';
import { LibrarySession } from '#data/session/library-session';
import { LibraryContext } from '#hooks/use-library';
import { startCommands } from '#keyboard/commands';
import { loadKeymap } from '#keyboard/keymap';
import * as rootRoute from '#root';
import * as welcomeRoute from '#routes/_browser+/_index';
import * as browserRoute from '#routes/_browser+/_layout';
import * as libraryRoute from '#routes/_browser+/library+/_layout';
import * as filmstripRoute from '#routes/_browser+/library+/filmstrip';
import * as gridRoute from '#routes/_browser+/library+/grid';
import * as readerRoute from '#routes/_browser+/library+/reader';
import type { FolderLocation, PhotoRoot } from '@prism/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { type ComponentType, type ReactNode, useEffect } from 'react';
import {
  createMemoryRouter,
  createRoutesStub,
  type NavigateFunction,
  RouterProvider,
  useNavigate,
} from 'react-router';
import { onTestFinished, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { commands, page } from 'vitest/browser';
// Declares the commands the component suite adds, such as `commands.mouse`.
import '@prism/vitest-config/browser';
import '#style.css';

// Keeps view transitions running so `viewTransition.finished` still fires without blocking
// Playwright clicks with the `<html>` overlay for 180-240 ms per navigation.
if (typeof document !== 'undefined' && !document.querySelector('[data-test-fast-motion]')) {
  const style = document.createElement('style');
  style.dataset.testFastMotion = '';
  style.textContent =
    '::view-transition-group(*),::view-transition-old(*),::view-transition-new(*){animation-duration:1ms!important;animation-delay:0ms!important}';
  document.head.append(style);
}

/**
 * Lets timeouts run in real time while also allowing `vi.advanceTimersByTimeAsync` to skip delays.
 */
export function skippableTimers() {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

/** Emulates `prefers-reduced-motion: reduce` for the rest of the test. */
export async function emulateReducedMotion() {
  const emulate = commands.emulateMedia as (media: {
    reducedMotion: 'reduce' | null;
  }) => Promise<void>;
  onTestFinished(() => emulate({ reducedMotion: null }));
  await emulate({ reducedMotion: 'reduce' });
}

/** Renders `ui` in a library session (`width × height`) with the app's keybindings and actions. */
export async function renderInLibrary(
  ui: ReactNode,
  {
    api = fakeAPI(),
    frameTV = fakeFrameTV(),
    handOver = fakeHandOver(),
    hidden = fakeHidden(),
    hosts = fakeHosts(),
    outbox = fakeOutbox(),
    pinnedOriginals = fakePinnedOriginals(),
    trash = fakeTrashAPI(),
    width = 800,
    height = 600,
    platform = 'darwin',
    location = 'local' as FolderLocation,
    root = undefined as Partial<PhotoRoot> | undefined,
    loader = undefined as
      | ((args: { library: LibrarySession; request: Request }) => Promise<unknown>)
      | undefined,
  } = {},
) {
  globalThis.app = fakeApp({
    frameTV,
    handOver,
    hidden,
    hosts,
    outbox,
    photos: api,
    pinnedOriginals,
    platform,
    trash,
  });
  await loadKeymap();
  saveKeybindings([]);
  onTestFinished(startCommands());
  const library = new LibrarySession(
    { id: '.', location, name: 'Pictures', session: 'test', ...root },
    api,
    trash,
  );
  onTestFinished(() => library.dispose());
  // The window's router applies changes to the URL at once rather than as transitions, as
  // `entry.client.tsx` has it, which the search field relies on to keep what is typed.
  const router = createMemoryRouter([
    {
      Component: () => (
        <QueryClientProvider client={library.queries}>
          <LibraryContext value={library}>
            <HiddenFoldersProvider>
              <EntryMenu>
                <div className="flex flex-col" style={{ height, width }}>
                  {ui}
                </div>
              </EntryMenu>
            </HiddenFoldersProvider>
          </LibraryContext>
        </QueryClientProvider>
      ),
      loader: loader && (({ request }) => loader({ library, request })),
      path: '/',
    },
    {
      // Ratings and runs to the Trash go through the library's action, as in the app.
      action: async ({ request }) => sessionAction(library, await request.formData()),
      path: '/library',
    },
  ]);
  return {
    library,
    screen: await render(<RouterProvider router={router} useTransitions={false} />),
  };
}

type StubRoute = Parameters<typeof createRoutesStub>[0][number];

/** Wraps a React Router route module as a `createRoutesStub` route definition. */
function fromModule(
  module: {
    default: ComponentType<never>;
    clientLoader?: unknown;
    clientAction?: unknown;
    shouldRevalidate?: unknown;
    ErrorBoundary?: ComponentType<never>;
    HydrateFallback?: ComponentType<never>;
  },
  route: Partial<StubRoute> = {},
) {
  return {
    Component: module.default,
    ErrorBoundary: module.ErrorBoundary,
    HydrateFallback: module.HydrateFallback,
    action: module.clientAction,
    loader: module.clientLoader,
    shouldRevalidate: module.shouldRevalidate,
    ...route,
  } as StubRoute;
}

const WINDOW = { height: 780, width: 1180 };
const history: { navigate?: NavigateFunction } = {};

function App() {
  const navigate = useNavigate();
  useEffect(() => {
    history.navigate = navigate;
  }, [navigate]);
  return <rootRoute.default />;
}

/** The app's routes, as `remix-flat-routes` lays out their files. */
const libraryRoutes = fromModule(libraryRoute, {
  children: [
    fromModule(gridRoute, { path: 'grid' }),
    fromModule(filmstripRoute, { path: 'filmstrip' }),
    fromModule(readerRoute, { path: 'reader' }),
  ],
  path: 'library',
});
const browserRoutes = fromModule(browserRoute, {
  children: [fromModule(welcomeRoute, { index: true }), libraryRoutes],
});
const AppStub = createRoutesStub([
  fromModule(rootRoute, { Component: App, children: [browserRoutes] }),
]);

/** Whether this file has rendered the app yet, so read what the window keeps in local storage. */
let started = false;

/** Renders the app's routes over `api` (defaults to `PHOTOS`), returning screen, api and navigate. */
export async function renderApp({
  api = fakeFolder(PHOTOS),
  hidden = fakeHidden(),
  hosts = fakeHosts(),
  initialEntry,
  open = true,
  saved = {},
}: {
  api?: ReturnType<typeof fakeFolder>;
  hidden?: ReturnType<typeof fakeHidden>;
  hosts?: ReturnType<typeof fakeHosts>;
  initialEntry?: string;
  open?: boolean;
  saved?: Record<string, object>;
} = {}) {
  if (started) {
    // Kept for as long as the window is open, which for a test is its whole file.
    setViewerPreferences({ fit: true, muted: false, showInfo: false, volume: 1 });
  } else {
    started = true;
    localStorage.clear();
    for (const [key, value] of Object.entries(saved)) {
      localStorage.setItem(key, JSON.stringify(value));
    }
  }
  globalThis.app = fakeApp({ hidden, hosts, photos: api, trash: fakeTrashAPI() });
  // The root route loads the keymap, and starts the commands, as the app does.
  saveKeybindings([]);
  if (window.innerWidth !== WINDOW.width || window.innerHeight !== WINDOW.height) {
    await page.viewport(WINDOW.width, WINDOW.height);
  }
  if (open) {
    await openLibrary();
    onTestFinished(() => requireLibrary().close());
  }
  return {
    api,
    navigate: (delta: number) => history.navigate?.(delta),
    screen: await render(
      <AppStub initialEntries={[initialEntry ?? (open ? '/library/grid' : '/')]} />,
    ),
  };
}
