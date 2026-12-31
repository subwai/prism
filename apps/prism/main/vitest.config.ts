import { defineTestConfig } from '@prism/vitest-config';
import type { Plugin } from 'vitest/config';

const VIRTUAL_ELECTRON_ID = '\0prism-electron-stub';

/**
 * Replaces the `electron` import during Node unit tests so loading main-process modules
 * (such as `media-protocol` or `sessions`) does not trigger Electron's ~100 MB binary download.
 */
function stubElectron(): Plugin {
  return {
    enforce: 'pre',
    load(id) {
      if (id === VIRTUAL_ELECTRON_ID) {
        return [
          'export const app = undefined;',
          'export const BrowserWindow = undefined;',
          'export const dialog = undefined;',
          'export const ipcMain = undefined;',
          'export const Menu = undefined;',
          'export const MessageChannelMain = undefined;',
          'export const nativeImage = undefined;',
          'export const nativeTheme = undefined;',
          'export const net = undefined;',
          'export const protocol = undefined;',
          'export const screen = undefined;',
          'export const shell = undefined;',
          'export const systemPreferences = undefined;',
          'export const utilityProcess = undefined;',
          'export const webContents = undefined;',
          'export default {};',
        ].join('\n');
      }
      return null;
    },
    name: 'prism:stub-electron',
    resolveId(id) {
      if (id === 'electron') {
        return VIRTUAL_ELECTRON_ID;
      }
      return null;
    },
  };
}

export default defineTestConfig({
  isolated: ['src/photos/host-worker/pinned-originals/__tests__/held-copies.test.ts'],
  unit: { plugins: [stubElectron()] },
});
