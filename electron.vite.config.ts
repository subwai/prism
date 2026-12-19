import { createMainConfig } from './apps/prism/main/electron.vite.config.ts';
import { createPreloadConfig } from './apps/prism/preload/electron.vite.config.ts';
import { defineConfig } from 'electron-vite';
import path from 'node:path';

export default defineConfig({
  main: createMainConfig(path.join(import.meta.dirname, 'apps/prism/main')),
  preload: createPreloadConfig(path.join(import.meta.dirname, 'apps/prism/preload')),
});
