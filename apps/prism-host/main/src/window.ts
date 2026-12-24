import { DockIcon } from '#dock-icon';
import iconPath from '@prism/brand/host-icon.png?asset';
import { app, BrowserWindow, type BrowserWindowConstructorOptions, nativeTheme } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const WINDOW_WIDTH = 720;
const WINDOW_HEIGHT = 560;
const MIN_WINDOW_WIDTH = 600;
const MIN_WINDOW_HEIGHT = 440;
const WINDOW_BACKGROUND = '#1c1c20';
/** The theme's `titlebar`, the height of the title bar the page draws. */
const TITLE_BAR_HEIGHT = 52;
/** Centres the traffic lights in the title bar. */
const TRAFFIC_LIGHT_INSET = 19;

const MAC_WINDOW_FRAME = {
  backgroundColor: '#00000000',
  titleBarStyle: 'hidden',
  // oxlint-disable-next-line id-length -- Electron's Point shape uses x/y.
  trafficLightPosition: { x: TRAFFIC_LIGHT_INSET, y: TRAFFIC_LIGHT_INSET },
  vibrancy: 'sidebar',
  visualEffectState: 'followWindow',
} as const satisfies BrowserWindowConstructorOptions;

/** Windows draws its minimize, maximize and close buttons over the page's own title bar. */
const WINDOWS_WINDOW_FRAME = {
  titleBarOverlay: {
    // Clear, so the page's title bar shows behind the buttons.
    color: '#00000000',
    height: TITLE_BAR_HEIGHT,
    // The theme's `label`.
    symbolColor: '#ffffffd9',
  },
  titleBarStyle: 'hidden',
} as const satisfies BrowserWindowConstructorOptions;

function rendererEntryPath(): string {
  return path.join(import.meta.dirname, '../renderer/index.html');
}

function isAllowedRendererUrl(targetUrl: string): boolean {
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) {
    try {
      return new URL(targetUrl).origin === new URL(devUrl).origin;
    } catch {
      return false;
    }
  }
  return targetUrl.startsWith(pathToFileURL(rendererEntryPath()).href);
}

/**
 * Manages the compact settings & status `BrowserWindow`: created on demand when the user clicks
 * the status icon and destroyed on close so idle memory stays minimal while the status icon stays alive.
 */
export class SettingsWindowController {
  /** Only macOS has a Dock. */
  readonly #dockIcon = process.platform === 'darwin' ? new DockIcon(app) : null;
  #window: BrowserWindow | null = null;

  get window(): BrowserWindow | null {
    return this.#window && !this.#window.isDestroyed() ? this.#window : null;
  }

  /** Creates the settings window if closed, or brings the existing window to the foreground. */
  openOrFocus(): BrowserWindow {
    const existing = this.window;
    if (existing) {
      if (existing.isMinimized()) {
        existing.restore();
      }
      existing.show();
      existing.focus();
      return existing;
    }

    nativeTheme.themeSource = 'dark';
    const hidden = !app.isPackaged && process.env.ELECTRON_HEADLESS === '1';
    if (!hidden) {
      this.#dockIcon?.showForWindow();
    }

    const window = new BrowserWindow({
      autoHideMenuBar: true,
      backgroundColor: WINDOW_BACKGROUND,
      height: WINDOW_HEIGHT,
      ...(process.platform === 'darwin' ? {} : { icon: iconPath }),
      minHeight: MIN_WINDOW_HEIGHT,
      minWidth: MIN_WINDOW_WIDTH,
      show: !hidden,
      title: 'Prism Host',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.join(import.meta.dirname, '../preload/index.cjs'),
        sandbox: true,
      },
      width: WINDOW_WIDTH,
      ...(process.platform === 'darwin' ? MAC_WINDOW_FRAME : {}),
      ...(process.platform === 'win32' ? WINDOWS_WINDOW_FRAME : {}),
    });

    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => {
      if (!isAllowedRendererUrl(url)) {
        event.preventDefault();
      }
    });

    window.on('closed', () => {
      if (this.#window === window) {
        this.#window = null;
      }
      this.#dockIcon?.hideAfterWindowClosed();
    });

    this.#window = window;

    const devUrl = process.env.ELECTRON_RENDERER_URL;
    if (devUrl) {
      window.loadURL(devUrl).catch(() => null);
    } else {
      window.loadFile(rendererEntryPath()).catch(() => null);
    }

    return window;
  }

  close(): void {
    this.window?.close();
  }
}
