import { runElectronDev } from './electron-dev.ts';
import electronPath from 'electron';

/**
 * Runs Prism Host's desktop app in development. Vite serves the desktop app renderer and builds and
 * watches the desktop app main, preload, and `@prism/host-service` server bundles: a new main or host
 * server restarts Electron (and its managed host child), and a new preload reloads the window.
 */
await runElectronDev({
  entry: 'out/host-desktop/main/index.js',
  executable: electronPath as unknown as string,
  mainConfigFile: 'apps/prism-host/main/electron.vite.config.ts',
  preloadConfigFile: 'apps/prism-host/preload/electron.vite.config.ts',
  rendererConfigFile: 'apps/prism-host/renderer/vite.config.ts',
  watchedBuilds: ['apps/prism-host/service/vite.config.ts'],
});
