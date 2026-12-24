import { fakeFolder, PHOTOS } from '#components/__tests__/fake-folder';
import { fakeFullScreen } from '#components/__tests__/fake-full-screen';
import { fakeHandOver } from '#components/__tests__/fake-hand-over';
import { fakeHosts } from '#components/__tests__/fake-hosts';
import { fakeOutbox } from '#components/__tests__/fake-outbox';
import { fakePinnedOriginals } from '#components/__tests__/fake-pinned-originals';
import { fakeUpdates } from '#components/__tests__/fake-updates';
import { EntryMenu } from '#components/entry-menu';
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
import { readKeybindings } from '@prism/keybindings';
import defaultKeybindings from '@prism/keybindings/default-keybindings.jsonc?raw';
import type { AppAPI, FolderLocation, KeybindingsState, PhotoRoot } from '@prism/shared';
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

/** Unsubscribes from what the fake app never sends. */
function unsubscribe() {
  // Nothing to stop.
}

const defaults = readKeybindings(defaultKeybindings).rules;
let keybindings: KeybindingsState = { defaults, error: null, user: [] };
// Shared across fake apps because the keymap follows the first app it loads with.
const keybindingListeners = new Set<(state: KeybindingsState) => void>();

/** Tells the window `keybindings.json` changed, as the main process does when it is saved. */
export function saveKeybindings(user: unknown, error: string | null = null) {
  keybindings = { defaults, error, user: error === null ? user : keybindings.user };
  for (const listener of keybindingListeners) {
    listener(keybindings);
  }
}

/**
 * What the preload script gives the window on `platform`, with the photos answered by `photos`,
 * moving to the Trash by `trash`, and the outbox and pinned folders of a library on a host by
 * `outbox` and `pinnedOriginals`.
 */
function fakeApp({
  photos,
  trash,
  platform = 'darwin',
  handOver = fakeHandOver(),
  hosts = fakeHosts(),
  outbox = fakeOutbox(),
  pinnedOriginals = fakePinnedOriginals(),
}: Pick<AppAPI, 'photos' | 'trash'> &
  Partial<Pick<AppAPI, 'handOver' | 'hosts' | 'outbox' | 'pinnedOriginals' | 'platform'>>): AppAPI {
  return {
    appearance: {
      getAccentColor: () => Promise.resolve(null),
      onAccentColorChange: () => unsubscribe,
    },
    debug: '',
    development: true,
    fullScreen: fakeFullScreen(),
    handOver,
    hosts,
    keybindings: {
      get: () => Promise.resolve(keybindings),
      onChange: (listener) => {
        keybindingListeners.add(listener);
        return () => keybindingListeners.delete(listener);
      },
      open: () => Promise.resolve(),
    },
    menu: { popUp: () => Promise.resolve() },
    onCommand: () => unsubscribe,
    outbox,
    photos,
    pinnedOriginals,
    platform,
    trash,
    updates: fakeUpdates(),
  };
}

/** Renders `ui` in a library session (`width × height`) with the app's keybindings and actions. */
export async function renderInLibrary(
  ui: ReactNode,
  {
    api = fakeAPI(),
    handOver = fakeHandOver(),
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
    handOver,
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
            <EntryMenu>
              <div className="flex flex-col" style={{ height, width }}>
                {ui}
              </div>
            </EntryMenu>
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
  hosts = fakeHosts(),
  initialEntry,
  open = true,
  saved = {},
}: {
  api?: ReturnType<typeof fakeFolder>;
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
  globalThis.app = fakeApp({ hosts, photos: api, trash: fakeTrashAPI() });
  // The root route loads the keymap, and starts the commands, as the app does.
  saveKeybindings([]);
  if (window.innerWidth !== WINDOW.width || window.innerHeight !== WINDOW.height) {
    await page.viewport(WINDOW.width, WINDOW.height);
  }
  if (open) {
    await openLibrary();
    onTestFinished(() => requireLibrary().close());
  }
  const screen = await render(
    <AppStub initialEntries={[initialEntry ?? (open ? '/library/grid' : '/')]} />,
  );
  return {
    api,
    navigate: (delta: number) => history.navigate?.(delta),
    screen,
  };
}
