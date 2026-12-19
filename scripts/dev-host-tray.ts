import { runElectronDev } from './electron-dev.ts';
import electronPath from 'electron';

/**
 * Runs Prism Host's desktop tray app in development. Vite serves the tray renderer and builds and
 * watches the tray main, tray preload, and `@prism/host` server bundles: a new tray main or host
 * server restarts Electron (and its managed host child), and a new preload reloads the window.
 */
await runElectronDev({
  entry: 'out/host-tray/main/index.js',
  executable: electronPath as unknown as string,
  mainConfigFile: 'apps/prism-host/tray/main/electron.vite.config.ts',
  preloadConfigFile: 'apps/prism-host/tray/preload/electron.vite.config.ts',
  rendererConfigFile: 'apps/prism-host/tray/renderer/vite.config.ts',
  watchedBuilds: ['apps/prism-host/server/vite.config.ts'],
});
