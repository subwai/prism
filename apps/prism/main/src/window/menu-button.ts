import { MENU_CHANNELS, type MenuPosition } from '@prism/shared';
import { BrowserWindow, ipcMain, Menu } from 'electron';

function isMenuPosition(value: unknown): value is MenuPosition {
  return (
    typeof value === 'object' &&
    value !== null &&
    'left' in value &&
    'top' in value &&
    Number.isFinite(value.left) &&
    Number.isFinite(value.top)
  );
}

/**
 * Lets the window's menu button open the app's menu. On Windows the page draws the title bar, so
 * there is no menu bar to open it from; the menu's keys work all the same.
 */
export function registerMenuButtonAPI(): void {
  ipcMain.handle(MENU_CHANNELS.popUp, (event, position: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window && isMenuPosition(position)) {
      Menu.getApplicationMenu()?.popup({
        window,
        // oxlint-disable-next-line id-length -- Electron's menus take x and y.
        x: Math.round(position.left),
        // oxlint-disable-next-line id-length -- Electron's menus take x and y.
        y: Math.round(position.top),
      });
    }
  });
}
