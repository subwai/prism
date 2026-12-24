import { isRendererURL, rendererOrigin, rendererURL } from '#renderer-url';
import { MAC_BACKGROUND, WINDOW_BACKGROUND } from '#window/background';
import { watchFullScreen } from '#window/full-screen';
import { keepWindowState, savedWindowState } from '#window/saved-state';
// Packaged builds take their icon from electron-builder, and development runs on macOS from a
// Prism-named copy of Electron.app; elsewhere they run inside the stock Electron.
import icon from '@prism/brand/icon.png?asset';
import {
  APP_NAME,
  DEBUG_ARGUMENT,
  DEVELOPMENT_ARGUMENT,
  MAC_TITLE_BAR,
  RENDERER_ORIGIN_ARGUMENT,
  WINDOWS_TITLE_BAR,
} from '@prism/shared';
import { app, BrowserWindow, type BrowserWindowConstructorOptions, nativeTheme } from 'electron';
import path from 'node:path';

const WINDOW_HEIGHT = 780;
const WINDOW_WIDTH = 1180;
const MIN_WINDOW_WIDTH = 740;
// Windows' minimize, maximize and close buttons, side by side.
const WINDOW_CONTROLS_WIDTH = 138;

// There is no menu bar on Windows: the renderer's menu button opens the menu instead.
const WINDOWS_FRAME = {
  // The buttons take room from the toolbar, so the narrowest window is wider by as much.
  minWidth: MIN_WINDOW_WIDTH + WINDOW_CONTROLS_WIDTH,
  ...WINDOWS_TITLE_BAR,
} as const satisfies BrowserWindowConstructorOptions;

/**
 * The window's arguments: the origin of the app's own pages, whether it runs unpackaged, and the
 * logs `DEBUG` turns on, which the sandbox keeps it from reading itself.
 */
function windowArguments() {
  const debug = process.env.DEBUG;
  return [
    `${RENDERER_ORIGIN_ARGUMENT}${rendererOrigin()}`,
    ...(app.isPackaged ? [] : [DEVELOPMENT_ARGUMENT]),
    ...(debug ? [`${DEBUG_ARGUMENT}${debug}`] : []),
  ];
}

/** Writes the window's debug logs to the terminal, after the main process's own. */
function forwardDebugLogs(window: BrowserWindow) {
  if (!process.env.DEBUG) {
    return;
  }
  window.webContents.on('console-message', ({ message }) => {
    if (message.includes('prism:')) {
      process.stderr.write(`[window] ${message}\n`);
    }
  });
}

export function createWindow(): void {
  // The renderer is styled dark only, so the native sidebar material must match it.
  nativeTheme.themeSource = 'dark';
  // End-to-end tests drive the window unseen, so a run doesn't take over the screen.
  const hidden = !app.isPackaged && process.env.ELECTRON_HEADLESS === '1';
  if (hidden) {
    app.dock?.hide();
  }
  const saved = savedWindowState();
  const window = new BrowserWindow({
    backgroundColor: WINDOW_BACKGROUND,
    height: WINDOW_HEIGHT,
    ...(!app.isPackaged && process.platform !== 'darwin' && { icon }),
    minHeight: 520,
    minWidth: MIN_WINDOW_WIDTH,
    show: !hidden,
    title: APP_NAME,
    webPreferences: {
      additionalArguments: windowArguments(),
      // A hidden page would otherwise pause animation frames, which zooming waits on.
      backgroundThrottling: !hidden,
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true,
    },
    width: WINDOW_WIDTH,
    ...saved?.bounds,
    ...(process.platform === 'darwin' && { ...MAC_BACKGROUND, ...MAC_TITLE_BAR }),
    ...(process.platform === 'win32' && WINDOWS_FRAME),
  });
  // Maximizing or filling the screen shows the window, which tests keep hidden.
  if (saved?.maximized && !hidden) {
    window.maximize();
  }
  if (saved?.fullScreen && !hidden) {
    window.setFullScreen(true);
  }
  keepWindowState(window);

  forwardDebugLogs(window);
  watchFullScreen(window);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!isRendererURL(url)) {
      event.preventDefault();
    }
  });

  // Back on the page it showed before restarting into an update, the only close that saves one.
  const page = saved?.page && new URL(saved.page, rendererURL());
  window.loadURL(page && isRendererURL(page.href) ? page.href : rendererURL().href);
}
