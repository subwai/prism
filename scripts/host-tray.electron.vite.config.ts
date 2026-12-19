import { createMainConfig } from '../apps/prism-host/tray/main/electron.vite.config.ts';
import { createPreloadConfig } from '../apps/prism-host/tray/preload/electron.vite.config.ts';
import { defineConfig } from 'electron-vite';
import path from 'node:path';
import { loadConfigFromFile } from 'vite';

export default defineConfig(async (env) => {
  const renderer = await loadConfigFromFile(
    env,
    path.join(import.meta.dirname, '../apps/prism-host/tray/renderer/vite.config.ts'),
  );
  return {
    main: createMainConfig(path.join(import.meta.dirname, '../apps/prism-host/tray/main')),
    preload: createPreloadConfig(path.join(import.meta.dirname, '../apps/prism-host/tray/preload')),
    renderer: renderer?.config,
  };
});
