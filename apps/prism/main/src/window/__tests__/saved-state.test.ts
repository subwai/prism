import type * as SavedStateModule from '#window/saved-state';
import type { BrowserWindow, Rectangle } from 'electron';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest';

function rect(left: number, top: number, width: number, height: number): Rectangle {
  // oxlint-disable-next-line id-length -- Electron's Rectangle shape uses x and y.
  return { height, width, x: left, y: top };
}

const getDisplayMatching = vi.fn<() => { workArea: Rectangle }>();
const getPath = vi.fn<() => string>();
const isFullScreenForPage = vi.fn(() => false);

let keepWindowState: typeof SavedStateModule.keepWindowState;
let reopenWhereLeft: typeof SavedStateModule.reopenWhereLeft;
let savedWindowState: typeof SavedStateModule.savedWindowState;

beforeAll(async () => {
  vi.resetModules();
  vi.doMock('electron', () => ({
    app: { getPath },
    screen: { getDisplayMatching },
  }));
  vi.doMock('#window/full-screen', () => ({
    isFullScreenForPage,
  }));
  ({ keepWindowState, reopenWhereLeft, savedWindowState } = await import('#window/saved-state'));
});

afterAll(() => {
  vi.doUnmock('electron');
  vi.doUnmock('#window/full-screen');
  vi.resetModules();
});

let userData = '';

beforeEach(async () => {
  vi.clearAllMocks();
  isFullScreenForPage.mockReturnValue(false);
  getDisplayMatching.mockReturnValue({ workArea: rect(0, 0, 1440, 900) });
  userData = await mkdtemp(path.join(tmpdir(), 'prism-window-state-'));
  getPath.mockReturnValue(userData);
  onTestFinished(() => rm(userData, { force: true, recursive: true }));
});

function fakeWindow({
  bounds = rect(40, 80, 900, 600),
  fullScreen = false,
  maximized = false,
  url = 'app://prism/library/filmstrip?folder=Trips&order=desc',
}: {
  bounds?: Rectangle;
  fullScreen?: boolean;
  maximized?: boolean;
  url?: string;
} = {}) {
  let onClose: (() => void) | undefined;
  const window = {
    getNormalBounds: () => bounds,
    isFullScreen: () => fullScreen,
    isMaximized: () => maximized,
    on: (event: string, listener: () => void) => {
      if (event === 'close') {
        onClose = listener;
      }
    },
    webContents: { getURL: () => url },
  };
  return {
    close: () => onClose?.(),
    window: window as unknown as BrowserWindow,
  };
}

describe('savedWindowState', () => {
  test('returns null when no state file exists or its contents are invalid', async () => {
    expect(savedWindowState()).toBeNull();

    const file = path.join(userData, 'window-state.json');
    await writeFile(file, 'not json');
    expect(savedWindowState()).toBeNull();

    await writeFile(file, JSON.stringify({ bounds: { ...rect(0, 0, 900, 600), height: '600' } }));
    expect(savedWindowState()).toBeNull();
  });

  test('returns null when the saved bounds are off the connected display', async () => {
    const file = path.join(userData, 'window-state.json');
    await writeFile(file, JSON.stringify({ bounds: rect(2000, 80, 900, 600), maximized: false }));
    expect(savedWindowState()).toBeNull();

    // Title bar below the bottom edge of the work area cannot be grabbed.
    await writeFile(file, JSON.stringify({ bounds: rect(40, 870, 900, 600), maximized: false }));
    expect(savedWindowState()).toBeNull();
  });

  test('saves bounds, maximized and window full-screen state on close and reads them back', () => {
    const { close, window } = fakeWindow({
      bounds: rect(40, 80, 900, 600),
      fullScreen: true,
      maximized: true,
    });
    keepWindowState(window);
    close();

    expect(savedWindowState()).toEqual({
      bounds: rect(40, 80, 900, 600),
      fullScreen: true,
      maximized: true,
    });
  });

  test('does not persist full screen when the window only went full screen for the page', () => {
    isFullScreenForPage.mockReturnValue(true);
    const { close, window } = fakeWindow({ fullScreen: true });
    keepWindowState(window);
    close();

    expect(savedWindowState()?.fullScreen).toBe(false);
  });

  test('saves the current page path and query when closing to restart into an update', () => {
    reopenWhereLeft();
    const { close, window } = fakeWindow({
      url: 'app://prism/library/filmstrip?folder=Trips&order=desc#top',
    });
    keepWindowState(window);
    close();

    expect(savedWindowState()?.page).toBe('/library/filmstrip?folder=Trips&order=desc#top');
  });
});
