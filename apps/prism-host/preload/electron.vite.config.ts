import { defineConfig } from 'electron-vite';
import path from 'node:path';

export default defineConfig({
  preload: {
    build: {
      emptyOutDir: true,
      externalizeDeps: false,
      lib: {
        entry: path.join(import.meta.dirname, 'src/index.ts'),
        fileName: () => 'index.cjs',
        // Sandboxed preloads require a single CommonJS bundle.
        formats: ['cjs'],
      },
      outDir: path.resolve(import.meta.dirname, '../../../out/host-desktop/preload'),
    },
    root: import.meta.dirname,
  },
});
