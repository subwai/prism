import { developmentExecutable, PRISM } from './development-app.ts';
import { runElectronDev } from './electron-dev.ts';

/**
 * Runs Prism in development. Vite serves the renderer, and builds the main process and the
 * preload script again whenever they change: a new main restarts Electron, and a new preload
 * reloads the window. The renderer uses React Router's framework mode, which needs its own Vite
 * config and dev server, so it is served apart from the other two.
 */
await runElectronDev({
  entry: '.',
  executable: await developmentExecutable(PRISM),
  mainConfigFile: 'apps/prism/main/electron.vite.config.ts',
  preloadConfigFile: 'apps/prism/preload/electron.vite.config.ts',
  rendererConfigFile: 'apps/prism/renderer/vite.config.ts',
});
