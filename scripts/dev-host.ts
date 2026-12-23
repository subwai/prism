import { developmentExecutable, PRISM_HOST } from './development-app.ts';
import { runElectronDev } from './electron-dev.ts';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

// Prism Host makes video stills with the ffmpeg on its path, which its installers bundle. Here it
// finds `ffmpeg-static`'s, the same build, so development needs nothing installed. Its types
// declare an ES default export, but it is a CommonJS module whose export is the path itself.
const ffmpegPath = require('ffmpeg-static') as string | null;
if (ffmpegPath === null) {
  throw new Error('ffmpeg-static has no ffmpeg for this computer.');
}
process.env.PATH = [path.dirname(ffmpegPath), process.env.PATH].join(path.delimiter);

/**
 * Runs Prism Host's desktop app in development. Vite serves the desktop app renderer and builds and
 * watches the desktop app main, preload, and `@prism/host-service` server bundles: a new main or host
 * server restarts Electron (and its managed host child), and a new preload reloads the window.
 */
await runElectronDev({
  entry: 'out/host-desktop/main/index.js',
  executable: await developmentExecutable(PRISM_HOST),
  mainConfigFile: 'apps/prism-host/main/electron.vite.config.ts',
  preloadConfigFile: 'apps/prism-host/preload/electron.vite.config.ts',
  rendererConfigFile: 'apps/prism-host/renderer/vite.config.ts',
  watchedBuilds: ['apps/prism-host/service/vite.config.ts'],
});
