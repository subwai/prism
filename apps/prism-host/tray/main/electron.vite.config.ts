import { defineConfig, type MainViteConfig } from 'electron-vite';
import path from 'node:path';

export function createMainConfig(root: string): MainViteConfig {
  return {
    build: {
      emptyOutDir: true,
      externalizeDeps: false,
      lib: {
        entry: {
          index: path.join(root, 'src/index.ts'),
        },
        fileName: (_format, entryName) => `${entryName}.js`,
        formats: ['es'],
      },
      outDir: path.resolve(root, '../../../../out/host-tray/main'),
    },
    root,
  };
}

export default defineConfig({ main: createMainConfig(import.meta.dirname) });
